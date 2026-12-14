/**
 * Page UI: owns the status line, the controls and the worker conversation.
 * Deliberately knows nothing about geometry — the shape library lives in the
 * worker, and arrives here as plain data.
 */
import type { WorkerRequest, WorkerResponse } from "./kernel/worker";
import type { Design } from "./design";
import type { ShapeCatalogEntry } from "./shapes/shapeLibrary";
import { defaultDesign } from "./design";
import { bedAdvice, describeSize } from "./printer";
import { autosave, parseDesign, restoreAutosave, serialiseDesign } from "./designFile";
import { createViewport } from "./viewport/viewport";
import { createDesignControls } from "./ui/designControls";
import { generateDesign } from "./ai/generateDesign";

function requireElement(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`index.html is missing ${selector}`);
  return element;
}

const statusEl = requireElement("#status");
const errorEl = requireElement("#error");
const viewportEl = requireElement("#viewport");
const controlsEl = requireElement("#controls");
const exportButton = requireElement("#export-stl") as HTMLButtonElement;
const fitButton = requireElement("#fit-view") as HTMLButtonElement;
const newButton = requireElement("#design-new") as HTMLButtonElement;
const openButton = requireElement("#design-open") as HTMLButtonElement;
const saveButton = requireElement("#design-save") as HTMLButtonElement;
const fileInput = requireElement("#design-file") as HTMLInputElement;
/** Export feedback, kept apart from the status line so the volume stays visible. */
const noteEl = requireElement("#note");
const aiDescription = requireElement("#ai-description") as HTMLTextAreaElement;
const aiGenerateButton = requireElement("#ai-generate") as HTMLButtonElement;
/** Progress, assumptions and refusals for the AI bar, kept out of #error. */
const aiMessage = requireElement("#ai-message");
/** Collapsed raw replies, for working out why a generation failed. */
const aiDetails = requireElement("#ai-details") as HTMLDetailsElement;
const aiRaw = requireElement("#ai-raw");

/** Surface failures on the page as well as in the console — never swallow. */
function showError(context: string, error: unknown): void {
  console.error(`[browser-cad] ${context}:`, error);
  statusEl.textContent = "Failed";
  statusEl.dataset.state = "error";
  errorEl.textContent = `${context}: ${
    error instanceof Error ? error.message : String(error)
  }`;
  errorEl.dataset.kind = "error";
  errorEl.hidden = false;
}

/**
 * Say why something was refused, without claiming the app has failed.
 *
 * A rejected file leaves the current design untouched and still buildable, so
 * the status line keeps showing its volume. Only the panel speaks up.
 */
function showNotice(text: string): void {
  console.warn(`[browser-cad] ${text}`);
  errorEl.textContent = text;
  errorEl.dataset.kind = "notice";
  errorEl.hidden = false;
}

/**
 * Say that this design cannot be built, which is not the same as a crash.
 *
 * A character the font has no glyph for, a cut that removes everything, a
 * self-intersecting outline — the app understood the design and will not build
 * it. There is no stack worth reading and nothing to report as a bug, so it is
 * shown as prose rather than under "Kernel error" (D67).
 *
 * The viewport keeps the last design that did build, which is deliberate — the
 * message needs something to be read against — so the panel says so, because
 * otherwise what is on screen looks like the answer.
 */
function showRefusal(message: string): void {
  console.warn(`[browser-cad] refused: ${message}`);
  statusEl.textContent = "Not built";
  statusEl.dataset.state = "refused";
  errorEl.textContent = `${message}\n\nThe last design that built is still on screen.`;
  errorEl.dataset.kind = "refusal";
  errorEl.hidden = false;
}

function clearError(): void {
  errorEl.hidden = true;
  errorEl.textContent = "";
  delete errorEl.dataset.kind;
  delete statusEl.dataset.state;
}

/**
 * Volume for the status line.
 *
 * Thousands separated and at most two decimals: a 40 mm cube is 64,000 mm³, and
 * three fixed decimals on that is six digits of noise. Small parts keep their
 * precision, which is where it actually tells you something.
 */
function formatVolume(mm3: number): string {
  return `${mm3.toLocaleString(undefined, { maximumFractionDigits: mm3 < 100 ? 3 : 2 })} mm³`;
}

/** Hand a generated file to the browser's downloader. */
function download(filename: string, bytes: ArrayBuffer | string, type: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    // Freed on a later tick: revoking synchronously can cancel the download
    // before the browser has read the blob.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

statusEl.textContent = "Loading kernel...";

// Built before the kernel is requested, so a machine without WebGL says so
// immediately instead of after a 23 MB download.
let viewport;
try {
  viewport = createViewport(viewportEl);
} catch (error) {
  showError("Could not start the 3D viewport", error);
  throw error;
}

const worker = new Worker(new URL("./kernel/worker.ts", import.meta.url), {
  type: "module",
});

// Fires for worker-level failures (e.g. the module itself fails to parse or
// load), which never reach our own onmessage error path.
worker.onerror = (event) => {
  event.preventDefault();
  showError("Kernel worker crashed", event.message || "see console");
};

/**
 * Rebuilds are debounced, so several can be in flight at once and they are not
 * guaranteed to come back in order. Each carries an id, and anything older than
 * the newest result is dropped.
 */
let nextRequestId = 1;
let newestShown = 0;
let controls: ReturnType<typeof createDesignControls> | null = null;
let shapeCatalog: ShapeCatalogEntry[] = [];
let formValid = true;
/** Cleared when the kernel rejects a design, so export cannot run ahead of it. */
let lastBuildSucceeded = false;
/**
 * Whether the panel is currently showing "this will not fit the bed".
 *
 * Tracked so the advice can be withdrawn when the design shrinks back under the
 * bed, without a build also clearing a notice about something else — a refused
 * file, say — that the user still needs to read.
 */
let bedAdviceShowing = false;

function requestBuild(design: Design): void {
  // Only clear a previous build failure. A notice about a file or an autosave
  // refers to something the user still needs to read.
  if (errorEl.dataset.kind !== "notice") clearError();
  statusEl.textContent = "Building…";
  worker.postMessage({
    type: "build",
    requestId: nextRequestId++,
    design,
  } satisfies WorkerRequest);
}

// Re-framing is now the only thing that moves the camera, so it needs a button.
fitButton.addEventListener("click", () => viewport.fitView());

/**
 * Whether the last autosave write failed, so the notice is shown once per
 * episode rather than on every keystroke — and so recovery can be announced.
 */
let autosaveFailing = false;

/**
 * Every edit goes through here: autosave first, then rebuild.
 *
 * Only edits autosave. The build that happens on page load does not, so a
 * damaged autosave entry survives being read and reported — it is replaced the
 * first time the user actually changes something, not the moment they look at
 * the page. See D30.
 */
function onDesignChanged(design: Design): void {
  const saved = autosave(design, window.localStorage);
  if (!saved.ok && !autosaveFailing) {
    // Said once, not on every keystroke: a full quota fails on every write, and
    // a notice that reappears forever is one the user learns to ignore.
    showNotice(`${saved.problem} Use Save to keep a copy as a file.`);
  } else if (saved.ok && autosaveFailing) {
    noteEl.textContent = "Autosave is working again";
    if (errorEl.dataset.kind === "notice") clearError();
  }
  autosaveFailing = !saved.ok;

  requestBuild(design);
}

saveButton.addEventListener("click", () => {
  const design = controls?.current();
  if (!design) {
    showNotice("Fix the highlighted field before saving.");
    return;
  }
  download("design.json", serialiseDesign(design), "application/json");
  noteEl.textContent = "Saved design.json";
});

// The button is the visible control; the file input is a hidden mechanism.
openButton.addEventListener("click", () => fileInput.click());

fileInput.addEventListener("change", async () => {
  const file = fileInput.files?.[0];
  // Reset immediately, or choosing the same file twice fires no second change.
  fileInput.value = "";
  if (!file || !controls) return;

  let text: string;
  try {
    text = await file.text();
  } catch (error) {
    showNotice(`Could not read ${file.name}: ${error}`);
    return;
  }

  const result = parseDesign(text, shapeCatalog);
  if (!result.ok) {
    // The design on screen is untouched, which is why this is a notice and not
    // an error: nothing has broken, the file was simply not usable.
    showNotice(`${file.name} was not loaded. ${result.problem}`);
    return;
  }
  clearError();
  noteEl.textContent = `Opened ${file.name}`;
  controls.replace(result.design);
});

/**
 * Describe a part, have Claude write the design, load it like an opened file.
 *
 * The result goes through the same confirmation New does, because it replaces
 * the current design just as completely — and through the same validator a
 * file does, before it ever gets here (D58).
 */
/**
 * Show what the model actually replied, collapsed.
 *
 * Only the reply text, which is all the endpoint ever returns — no headers, no
 * key. Written with `textContent`, so a reply full of angle brackets is text
 * rather than markup.
 */
function showAttempts(transcript: { attempt: number; raw: string; problem?: string }[]): void {
  if (transcript.length === 0) {
    aiDetails.hidden = true;
    return;
  }
  aiRaw.textContent = transcript
    .map(({ attempt, raw, problem }) =>
      [
        `── Attempt ${attempt} ${problem ? "— rejected" : "— accepted"} ──`,
        problem ?? "",
        raw === "" ? "(no reply)" : raw,
      ]
        .filter((line) => line !== "")
        .join("\n"),
    )
    .join("\n\n");
  aiDetails.hidden = false;
}

aiGenerateButton.addEventListener("click", async () => {
  if (!controls) return;

  const description = aiDescription.value;
  aiGenerateButton.disabled = true;
  // Last run's replies are about last run's question.
  aiDetails.hidden = true;
  aiDetails.open = false;
  aiRaw.textContent = "";
  // Said before the first request, not after: a generation takes seconds, and
  // a button that just goes quiet looks broken.
  const say = (text: string, kind: "working" | "assumptions" | "error"): void => {
    aiMessage.textContent = text;
    aiMessage.dataset.kind = kind;
  };
  say("Asking Claude…", "working");

  try {
    const outcome = await generateDesign({
      description,
      catalog: shapeCatalog,
      isDev: import.meta.env.DEV,
      onAttempt: (attempt) =>
        say(
          attempt === 1
            ? "Asking Claude…"
            : "The first answer did not validate. Sending the error back for one retry…",
          "working",
        ),
    });

    if (!outcome.ok) {
      say(outcome.problem, "error");
      // Opened on a failure, because that is the only time anyone wants it.
      showAttempts(outcome.transcript);
      aiDetails.open = outcome.transcript.length > 0;
      console.warn(`[browser-cad] generate failed: ${outcome.problem}`);
      return;
    }

    // Kept on success too, collapsed: useful when the design is valid but not
    // what was asked for.
    showAttempts(outcome.transcript);

    // Same question New asks, for the same reason: this throws away work.
    if (!window.confirm("Replace the current design with Claude's? The current one will be lost.")) {
      say("Kept your current design. Claude's was discarded.", "working");
      return;
    }

    clearError();
    noteEl.textContent = `Loaded Claude's design${outcome.attempts > 1 ? " (on the retry)" : ""}`;
    controls.replace(outcome.design);
    say(
      outcome.assumptions === ""
        ? "Claude noted no assumptions."
        : `Claude's assumptions: ${outcome.assumptions}`,
      "assumptions",
    );
  } finally {
    aiGenerateButton.disabled = false;
  }
});

newButton.addEventListener("click", () => {
  if (!controls) return;
  if (!window.confirm("Start a new design? The current one will be replaced.")) return;
  clearError();
  noteEl.textContent = "";
  controls.reset();
});

exportButton.disabled = true;
exportButton.addEventListener("click", () => {
  const design = controls?.current();
  if (!design) return;
  exportButton.disabled = true;
  noteEl.textContent = "Exporting…";
  worker.postMessage({ type: "exportStl", design } satisfies WorkerRequest);
});

worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
  const message = event.data;
  switch (message.type) {
    case "ready": {
      statusEl.textContent = "Kernel ready";
      shapeCatalog = message.catalog;

      // Pick up where they left off, unless the slot is empty or damaged.
      const restored = restoreAutosave(shapeCatalog, window.localStorage);
      if (restored.status === "unreadable") {
        showNotice(
          `Your last design could not be restored, so this is a fresh one. ${restored.problem}`,
        );
      }
      const initialDesign =
        restored.status === "restored" ? restored.design : defaultDesign(shapeCatalog);

      controls = createDesignControls(controlsEl, {
        catalog: shapeCatalog,
        initialDesign,
        onChange: onDesignChanged,
        onValidityChange: (valid) => {
          formValid = valid;
          // Never export something the viewport is not showing.
          exportButton.disabled = !valid || !lastBuildSucceeded;
          if (!valid) noteEl.textContent = "";
        },
      });
      const design = controls.current();
      if (design) requestBuild(design);
      break;
    }
    case "result": {
      // A slower earlier build landing after a newer one would show stale
      // geometry; ignore anything we have already been overtaken by.
      if (message.requestId < newestShown) break;
      newestShown = message.requestId;
      try {
        viewport.showPart(message.mesh);
      } catch (error) {
        showError("Could not render the shape", error);
        break;
      }

      /*
       * Before the status line, not after: withdrawing a stale bed notice goes
       * through `clearError`, which also clears the status line's state.
       */
      const advice = bedAdvice(message.sizeMm);
      if (advice) {
        showNotice(advice);
        bedAdviceShowing = true;
      } else if (bedAdviceShowing) {
        clearError();
        bedAdviceShowing = false;
      }

      statusEl.textContent = `${formatVolume(message.volumeMm3)} · ${describeSize(message.sizeMm)}`;
      statusEl.dataset.state = "done";
      lastBuildSucceeded = true;
      exportButton.disabled = !formValid;
      break;
    }
    case "stl":
      try {
        download(message.filename, message.bytes, "model/stl");
      } catch (error) {
        noteEl.textContent = "";
        showError("Could not save the STL", error);
        exportButton.disabled = false;
        break;
      }
      noteEl.textContent = `Saved ${message.filename} · ${Math.round(
        message.bytes.byteLength / 1024,
      )} KB`;
      exportButton.disabled = false;
      break;
    case "error":
      noteEl.textContent = "";
      // The viewport is deliberately left alone in both cases: the last design
      // that did build stays on screen, so the message has something to be read
      // against.
      if (message.kind === "refusal") {
        showRefusal(message.message);
      } else {
        if (message.stack) console.error(message.stack);
        showError("Kernel error", new Error(message.message));
      }
      lastBuildSucceeded = false;
      exportButton.disabled = true;
      break;
  }
};
