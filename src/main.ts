/**
 * Page UI: owns the status line, the controls and the worker conversation.
 * Deliberately knows nothing about geometry — the shape library lives in the
 * worker, and arrives here as plain data.
 */
import type { WorkerRequest, WorkerResponse } from "./kernel/worker";
import type { AttachedMesh, Design, ItemDesign, MeshDesign, ScriptDesign } from "./design";
import type { ShapeCatalogEntry } from "./shapes/shapeLibrary";
import {
  DESIGN_VERSION,
  defaultDesign,
  defaultScriptDesign,
  isMeshDesign,
  isScriptDesign,
  starterScriptFor,
} from "./design";
import { importMesh } from "./meshio/importMesh";
import { encodeMesh } from "./meshio/payload";
import { describeRepair } from "./meshio/repair";
import { createMeshControls } from "./ui/meshControls";
import { isRefusal } from "./refusal";
import { bedAdvice, describeSize } from "./printer";
import { isExportFormat } from "./kernel/exportFormats";
import { autosave, parseDesign, restoreAutosave, serialiseDesign, validateDesign } from "./designFile";
import { createViewport } from "./viewport/viewport";
import { createDesignControls } from "./ui/designControls";
import { createScriptControls } from "./ui/scriptControls";
import { createLaneSwitcher } from "./ui/lanes";
import { renderNote } from "./ui/richText";
import { renderViews } from "./ui/snapshot";
import { describeCost, totalUsage } from "./ai/cost";
import { summarise } from "./print/printability";
import type { PrintReport } from "./print/printability";
import { scriptFromItems } from "./script/fromItems";
import { generateDesign } from "./ai/generateDesign";
import type { ReviewOutcome } from "./ai/generateDesign";
import type { PartMesh } from "./mesh";

/*
 * Tell the page's own watchdog that the app's JavaScript ran.
 *
 * The very first statement, before anything that could throw — including the
 * element lookups below. Without it the watchdog in index.html speaks up after
 * fifteen seconds, which is right when a module failed to load and wrong once
 * we have got this far and can report properly for ourselves.
 */
(window as unknown as { __browserCadAlive?: boolean }).__browserCadAlive = true;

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
const exportFormat = requireElement("#export-format") as HTMLSelectElement;
/** Export feedback, kept apart from the status line so the volume stays visible. */
const noteEl = requireElement("#note");
const shapesTab = requireElement("#lane-shapes") as HTMLButtonElement;
const scriptTab = requireElement("#lane-script") as HTMLButtonElement;
const meshTab = requireElement("#lane-mesh") as HTMLButtonElement;
const aiDescription = requireElement("#ai-description") as HTMLTextAreaElement;
const aiGenerateButton = requireElement("#ai-generate") as HTMLButtonElement;
/** Progress, assumptions and refusals for the AI bar, kept out of #error. */
const aiMessage = requireElement("#ai-message");
/** Collapsed raw replies, for working out why a generation failed. */
const aiDetails = requireElement("#ai-details") as HTMLDetailsElement;
const aiRaw = requireElement("#ai-raw");
/** What the last generation cost, from the API's own token counts. */
const aiCost = requireElement("#ai-cost");
/** Whether the A1 can make what is on screen (D94). */
const printabilityEl = requireElement("#printability") as HTMLDetailsElement;
const printabilitySummary = requireElement("#printability-summary");
const printabilityChecks = requireElement("#printability-checks");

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

/**
 * Say that this *format* cannot carry the part, which is not the design's fault.
 *
 * The part on screen built, measured and is perfectly printable; STEP simply
 * has no way to describe a blended surface (D92). So the status line is left
 * showing the volume it was showing, nothing is marked unbuildable, and only
 * the panel speaks — amber, like every other refusal.
 */
function showExportRefusal(message: string): void {
  console.warn(`[browser-cad] export refused: ${message}`);
  errorEl.textContent = `${message}

The design itself is fine and is still on screen.`;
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
// Annotated rather than inferred: the worker's message handler is a function
// declaration and so is hoisted above this assignment, which leaves TypeScript
// unable to work the type out on its own.
let viewport: ReturnType<typeof createViewport>;
try {
  viewport = createViewport(viewportEl);
} catch (error) {
  showError("Could not start the 3D viewport", error);
  throw error;
}

/*
 * How long the kernel gets, and what happens when it runs out.
 *
 * Three different waits, because three different things go wrong:
 *
 *  - **Loading.** 23 MB of WebAssembly, so a cold first load is genuinely slow.
 *    Sixty seconds is past any honest load on this machine and well short of
 *    waiting forever on a kernel that is never coming.
 *  - **Building.** A heavy build — a long line of text, a large loft — takes a
 *    few seconds. A script with `while (true)` in it takes the rest of the
 *    afternoon, and JavaScript cannot interrupt itself, so the only way out is
 *    for the page to terminate the worker (D70).
 *  - **Exporting.** The same, but the export tessellates five times finer than
 *    the display, so it is allowed considerably longer.
 *
 * These were 30 s and 120 s until a browser test watched the shoe-sole sample
 * get killed mid-build and the kernel restarted under it — the app aborting a
 * design it ships. Measured: 7.9 s to build and 2.2 s to mesh in Node, 14.4 s
 * in an idle headless Chromium, and over 30 s on a machine running the rest of
 * the suite at the same time. A shared CI runner is slower again.
 *
 * Being patient is nearly free here and being impatient is not. The kernel is
 * in a worker, so a long wait never freezes the page; the cost of 90 s is that
 * a genuinely hung script is called out a minute later than it might have been.
 * The cost of 30 s was a legitimate part dying on a loaded machine. See D90.
 */
const KERNEL_LOAD_TIMEOUT_MS = 60_000;
const BUILD_TIMEOUT_MS = 90_000;
const EXPORT_TIMEOUT_MS = 240_000;

let worker = startWorker();
/** True once the catalogue has arrived, so a restart does not rebuild the UI. */
let kernelStarted = false;
/** Armed whenever the worker owes us an answer. */
let watchdog: ReturnType<typeof setTimeout> | undefined;

function startWorker(): Worker {
  const created = new Worker(new URL("./kernel/worker.ts", import.meta.url), {
    type: "module",
  });

  // Fires for worker-level failures (e.g. the module itself fails to parse or
  // load), which never reach our own onmessage error path.
  created.onerror = (event) => {
    event.preventDefault();
    clearWatchdog();
    showError("Kernel worker crashed", event.message || "see console");
  };

  created.onmessage = onWorkerMessage;
  return created;
}

function clearWatchdog(): void {
  clearTimeout(watchdog);
  watchdog = undefined;
}

/**
 * Scripts the worker is currently trying, by request id.
 *
 * Only the kernel can say whether a script builds, and the AI needs that answer
 * before anything is applied (D75). So the page asks and waits — which means
 * keeping track of who is waiting, since a rehearsal and a build can be in
 * flight at the same time.
 */
const pendingTrials = new Map<number, (result: { ok: true } | { ok: false; problem: string }) => void>();

/** Scripts the worker is rendering a mesh of, for the review round (D88). */
const pendingMeshes = new Map<number, (mesh: PartMesh | null) => void>();

/**
 * How long a rehearsal gets before it is written off.
 *
 * The same budget a real build gets, for the same reason (D90): a script Claude
 * wrote can be every bit as heavy as one of the samples, and rejecting a design
 * that merely took a while to build would send it back to be "fixed" when there
 * was nothing wrong with it.
 */
const TRY_SCRIPT_TIMEOUT_MS = 90_000;

/**
 * Ask the worker to build a script and hand back its mesh.
 *
 * The same rehearsal `tryScript` runs, keeping the mesh instead of discarding
 * it — so the review round costs no extra build.
 */
function meshOfScript(source: string): Promise<PartMesh | null> {
  return new Promise((resolve) => {
    const requestId = nextRequestId++;
    let settled = false;
    const finish = (mesh: PartMesh | null): void => {
      if (settled) return;
      settled = true;
      pendingMeshes.delete(requestId);
      clearTimeout(timer);
      resolve(mesh);
    };
    const timer = setTimeout(() => finish(null), TRY_SCRIPT_TIMEOUT_MS);
    pendingMeshes.set(requestId, finish);
    worker.postMessage({ type: "meshScript", requestId, source } satisfies WorkerRequest);
  });
}

/**
 * Ask the worker whether a script builds.
 *
 * Never rejects: a script that does not build is an answer, not an exception,
 * and so is a kernel that has stopped responding. The caller gets a reason
 * either way and decides what to do with it.
 */
function tryScript(source: string): Promise<{ ok: true } | { ok: false; problem: string }> {
  return new Promise((resolve) => {
    const requestId = nextRequestId++;
    let settled = false;
    const finish = (result: { ok: true } | { ok: false; problem: string }): void => {
      if (settled) return;
      settled = true;
      pendingTrials.delete(requestId);
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      // A script that never finishes hangs the worker; the rehearsal is exactly
      // where that is most likely, since nobody has looked at this code before.
      finish({
        ok: false,
        problem:
          `The script was still running after ${Math.round(TRY_SCRIPT_TIMEOUT_MS / 1000)} seconds, ` +
          "so it was stopped. It may contain a loop that never ends, or ask for far more " +
          "geometry than a part needs.",
      });
      restartWorker();
    }, TRY_SCRIPT_TIMEOUT_MS);

    pendingTrials.set(requestId, finish);
    worker.postMessage({ type: "tryScript", requestId, source } satisfies WorkerRequest);
  });
}

/**
 * Expect an answer from the worker, and say something if it never comes.
 *
 * Every message from the worker disarms this, including an error — so a kernel
 * that refuses a design promptly is not also accused of hanging.
 */
function expectAnswer(timeoutMs: number, onTimeout: () => void): void {
  clearWatchdog();
  watchdog = setTimeout(() => {
    watchdog = undefined;
    onTimeout();
  }, timeoutMs);
}

/**
 * Stop a worker that is not coming back, and start a fresh one.
 *
 * `terminate()` is the only thing that interrupts a runaway script: it stops
 * the thread wherever it is, mid-loop. The replacement reloads the kernel from
 * the browser's cache, which takes a few seconds, and deliberately does **not**
 * rebuild afterwards — the design that hung the last one would hang this one
 * too. The next edit starts a build, by which time the user has had a chance to
 * change whatever it was.
 */
function restartWorker(): void {
  worker.terminate();
  // Anything waiting on the worker it just killed will never hear back.
  for (const settle of [...pendingTrials.values()]) {
    settle({ ok: false, problem: "The kernel was restarted before this script could be checked." });
  }
  pendingTrials.clear();
  for (const settle of [...pendingMeshes.values()]) settle(null);
  pendingMeshes.clear();
  statusEl.textContent = "Restarting kernel…";
  delete statusEl.dataset.state;
  lastBuildSucceeded = false;
  exportButton.disabled = true;
  worker = startWorker();
}

/**
 * Rebuilds are debounced, so several can be in flight at once and they are not
 * guaranteed to come back in order. Each carries an id, and anything older than
 * the newest result is dropped.
 */
let nextRequestId = 1;
let newestShown = 0;

/*
 * Which sidebar is up lives in `ui/lanes.ts`, not here.
 *
 * It used to be a `lane` variable sitting beside the mounted controls — two
 * records of one fact, and therefore two things that could disagree. The
 * symptom was an item list reading "1. Box" beside a viewport showing a lofted
 * shoe. The switcher now derives everything from what is actually mounted, and
 * is testable without a browser, which this file is not (D82).
 */
const lanes = createLaneSwitcher({
  host: {
    clear: () => controlsEl.replaceChildren(),
    setActiveTab: (kind) => {
      shapesTab.setAttribute("aria-pressed", String(kind === "shapes"));
      scriptTab.setAttribute("aria-pressed", String(kind === "script"));
      meshTab.setAttribute("aria-pressed", String(kind === "mesh"));
      // Enabled only while it is the lane on screen: there is no way to switch
      // *to* an imported mesh, only to open one, so a clickable tab would be a
      // button that does nothing.
      meshTab.disabled = kind !== "mesh";
      // A breadcrumb, so a console says what the sidebar did and when. Two
      // sidebar bugs have now reached AK's screen, and both were reported from
      // a screenshot with no way to see the sequence that led to it.
      console.info(`[browser-cad] sidebar: ${kind} lane`);
    },
    /*
     * Ask the DOM, not the bookkeeping.
     *
     * `#item-list` is the item editor's list and `#script-source` is the script
     * editor's textarea; exactly one of them should be in the sidebar. Checking
     * both directions catches a lane that failed to mount *and* one that failed
     * to be cleared away.
     */
    describeMismatch: (kind) => {
      /*
       * One marker per lane, each the thing only that lane puts in the sidebar:
       * the item editor's list, the script editor's textarea, the imported
       * mesh's summary line. Checking that the wanted one is present *and*
       * that neither of the others is catches a lane that failed to mount and
       * one that failed to be cleared away.
       */
      const markers: Record<typeof kind, string> = {
        shapes: "#item-list",
        script: "#script-source",
        mesh: "#mesh-summary",
      };
      if (!controlsEl.querySelector(markers[kind])) {
        return `the sidebar has no ${markers[kind]} in it`;
      }
      for (const [other, selector] of Object.entries(markers)) {
        if (other !== kind && controlsEl.querySelector(selector)) {
          return `the sidebar still holds ${selector}`;
        }
      }
      return null;
    },
  },
  makeItemControls: (design) => {
    const items = createDesignControls(controlsEl, {
      catalog: shapeCatalog,
      initialDesign: design,
      onChange: onDesignChanged,
      onValidityChange: onFormValidity,
    });
    return {
      kind: "shapes",
      current: () => items.current(),
      replace: (next) => items.replace(next as ItemDesign),
      reset: () => items.reset(),
      notify: (text) => items.notify(text),
      destroy: () => items.destroy(),
    };
  },
  makeMeshControls: (design) => {
    const mesh = createMeshControls(controlsEl, {
      initialDesign: design,
      onChange: onDesignChanged,
      // An imported mesh has nothing to reset to, so "start over" means a
      // fresh design in the shapes lane — the same thing New does, and it asks
      // the same question first because it throws the import away.
      onReset: () => {
        if (!window.confirm("Start a new design? The imported mesh will be discarded.")) return;
        clearError();
        noteEl.textContent = "";
        showDesign(defaultDesign(shapeCatalog));
      },
      onUseInScript: () => {
        /*
         * The hybrid workflow, in one click: the mesh moves into a script with
         * itself attached, and the script opens on something that already
         * builds — `return importMesh("…")` — so the first edit is a cut or a
         * hole rather than working out the incantation.
         *
         * No confirmation, because nothing is lost: the same mesh is carried
         * into the new design.
         */
        const current = lanes.controls?.current();
        if (!current || !isMeshDesign(current)) return;
        const name = current.mesh.filename;
        clearError();
        noteEl.textContent = `${name} is attached to this script`;
        showDesign({
          version: DESIGN_VERSION,
          script: {
            source: starterScriptFor(name),
            params: {},
            meshes: { [name]: { payload: current.mesh.payload, notes: current.mesh.notes } },
          },
        });
      },
    });
    return {
      kind: "mesh",
      current: () => mesh.current(),
      replace: (next) => mesh.replace(next as MeshDesign),
      // Nothing to reset to; New is what starts over, through `onReset` above.
      reset: () => mesh.replace(design),
      notify: (text) => mesh.notify(text),
      destroy: () => mesh.destroy(),
    };
  },
  makeScriptControls: (design) => {
    const script = createScriptControls(controlsEl, {
      initialDesign: design,
      onChange: onDesignChanged,
      onValidityChange: onFormValidity,
      onAttachMesh: async () => {
        const chosen = await askForMesh();
        if (!chosen) return null;
        const current = lanes.controls?.current();
        if (!current || !isScriptDesign(current)) return null;
        clearError();
        noteEl.textContent = `Attached ${chosen.name}`;
        // Through `showDesign` like every other whole-design change, so the
        // sidebar and the viewport move together.
        showDesign({
          ...current,
          script: {
            ...current.script,
            meshes: { ...(current.script.meshes ?? {}), [chosen.name]: chosen.attached },
          },
        });
        return chosen.name;
      },
    });
    return {
      kind: "script",
      current: () => script.current(),
      replace: (next) => script.replace(next as ScriptDesign),
      reset: () => script.reset(),
      notify: (text) => script.notify(text),
      destroy: () => script.destroy(),
      showRun: (declared, notes) => script.showRun(declared, notes),
    };
  },
});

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
  expectAnswer(BUILD_TIMEOUT_MS, () => {
    showError(
      "The kernel stopped responding",
      new Error(
        `This design did not finish building within ${Math.round(BUILD_TIMEOUT_MS / 1000)} seconds, ` +
          "so the kernel was stopped and restarted. A script with a loop that never ends " +
          "does this, and so does one asking for far more geometry than a part needs. " +
          "Nothing was lost — change the design and it will build again.",
      ),
    );
    restartWorker();
  });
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

/**
 * Show a design, and report it visibly if the sidebar will not take it.
 *
 * `lanes.apply` throws when the sidebar ends up disagreeing with the design, and
 * every caller here is an event handler — where a thrown error goes to the
 * console and nowhere a person would look. Fail fast *and visibly* is the rule
 * (CLAUDE.md), so it is caught once, here.
 */
function showDesign(design: Design): void {
  try {
    lanes.apply(design);
  } catch (error) {
    showError("The sidebar could not show this design", error);
  }
}

/**
 * Photograph what a script builds, for Claude's look-at-it round (D88).
 *
 * Builds the script in the worker, takes the mesh that comes back, and renders
 * three views of it in the page. Returns nothing if anything is in the way —
 * the round is an improvement, not a requirement, and a generation should not
 * fail because a picture could not be taken.
 */
async function viewsOfScript(source: string): Promise<{ name: string; base64: string }[]> {
  const built = await meshOfScript(source);
  if (!built) return [];
  try {
    return renderViews(built);
  } catch (error) {
    console.warn("[browser-cad] could not render views for review:", error);
    return [];
  }
}

/**
 * Ask for a mesh file and repair it, for whoever wants one.
 *
 * One implementation, two callers: the script lane's Attach button and the mesh
 * lane's Edit in a script button both end up here, because reading a file and
 * repairing it is the page's job and neither sidebar module knows any geometry.
 *
 * A second hidden file input, not the one Open uses: that one's change handler
 * decides what kind of design a file is, and reusing it would mean two handlers
 * racing over the same element.
 */
function askForMesh(): Promise<{ name: string; attached: AttachedMesh } | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".stl,.3mf,model/stl,model/3mf";
    input.hidden = true;

    /*
     * Cancelling a file dialog fires nothing at all in most browsers, so a
     * promise that only settled on `change` would hang for ever and leave the
     * Attach button disabled. `cancel` is fired by browsers that support it;
     * the focus fallback covers the rest.
     */
    let settled = false;
    const finish = (value: { name: string; attached: AttachedMesh } | null): void => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(value);
    };

    input.addEventListener("cancel", () => finish(null));
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return finish(null);
      try {
        const imported = await importMesh(file.name, await file.arrayBuffer());
        finish({
          name: file.name,
          attached: { payload: encodeMesh(imported.mesh), notes: describeRepair(imported.report) },
        });
      } catch (error) {
        if (isRefusal(error)) showNotice(`${file.name} was not attached. ${error.message}`);
        else showError(`Could not attach ${file.name}`, error);
        finish(null);
      }
    });

    document.body.append(input);
    input.click();
  });
}

function onFormValidity(valid: boolean): void {
  formValid = valid;
  // Never export something the viewport is not showing.
  exportButton.disabled = !valid || !lastBuildSucceeded;
  if (!valid) noteEl.textContent = "";
}

shapesTab.addEventListener("click", () => {
  if (lanes.kind === "shapes") return;
  /*
   * There is no way back from either of the other lanes: a script is code, and
   * nothing can work out which library shapes it was trying to be; an imported
   * mesh never was library shapes at all. So this throws the current design
   * away, and says which one it is throwing away.
   */
  const leaving = lanes.kind === "mesh" ? "imported mesh" : "script";
  if (!window.confirm(`Switch to shapes? The ${leaving} will be lost — save it first if you want it.`)) {
    return;
  }
  clearError();
  noteEl.textContent = "";
  showDesign(defaultDesign(shapeCatalog));
});

scriptTab.addEventListener("click", () => {
  if (lanes.kind === "script") return;
  const current = lanes.controls?.current();
  if (!current || isScriptDesign(current)) {
    lanes.controls?.notify("Fix the highlighted field before switching to a script.");
    return;
  }
  if (isMeshDesign(current)) {
    // There is nothing to convert: a script describes how to build a part, and
    // an imported mesh is a part with no description of how it was made.
    if (!window.confirm("An imported mesh cannot be turned into a script. Start from the example script instead? The mesh will be discarded.")) {
      return;
    }
    clearError();
    noteEl.textContent = "";
    showDesign(defaultScriptDesign());
    return;
  }

  // The shapes become the script that builds the same part, so the script lane
  // opens on something that already works rather than on a blank page.
  const converted = scriptFromItems(current);
  if (!converted.ok) {
    // An imported outline is the one thing a script cannot describe. Say so,
    // and offer the way forward rather than leaving the lane unreachable.
    lanes.controls?.notify(converted.problem);
    if (!window.confirm(`${converted.problem}\n\nStart from the example script instead? These shapes will be lost.`)) {
      return;
    }
    clearError();
    noteEl.textContent = "";
    showDesign(defaultScriptDesign());
    return;
  }
  clearError();
  noteEl.textContent = "Converted your shapes to a script";
  showDesign({ version: current.version, script: { source: converted.source, params: {} } });
});

saveButton.addEventListener("click", () => {
  const design = lanes.controls?.current();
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
  if (!file || !lanes.controls) return;

  const name = file.name.toLowerCase();

  /*
   * A mesh file is read as bytes, not as text, and goes through the importer.
   *
   * Decided on the extension here only to choose *how to read the file*; what
   * it actually is gets worked out from its first bytes, because the extension
   * on a downloaded model is the least reliable thing about it (`importMesh`).
   */
  if (name.endsWith(".stl") || name.endsWith(".3mf")) {
    noteEl.textContent = `Reading ${file.name}…`;
    try {
      const imported = await importMesh(file.name, await file.arrayBuffer());
      clearError();
      noteEl.textContent = `Imported ${file.name}`;
      showDesign({
        version: DESIGN_VERSION,
        mesh: {
          filename: file.name,
          payload: encodeMesh(imported.mesh),
          notes: describeRepair(imported.report),
        },
      });
    } catch (error) {
      noteEl.textContent = "";
      /*
       * A file that cannot be imported is a refusal, not a failure: the app
       * understood it and will not take it, and the design on screen is
       * untouched. Anything else really is a bug and keeps its stack.
       */
      if (isRefusal(error)) showNotice(`${file.name} was not imported. ${error.message}`);
      else showError(`Could not import ${file.name}`, error);
    }
    return;
  }

  let text: string;
  try {
    text = await file.text();
  } catch (error) {
    showNotice(`Could not read ${file.name}: ${error}`);
    return;
  }

  /*
   * A `.js` file is a script, not a design document.
   *
   * The samples in `samples/` are kept as plain JavaScript because that is what
   * a person can read and edit — a script wrapped in JSON, with every newline
   * escaped, is not. Rather than keep each one twice, the app reads either:
   * a `.js` file becomes a script design, and anything else is parsed as JSON.
   */
  const result = name.endsWith(".js")
    ? validateDesign({ version: DESIGN_VERSION, script: { source: text, params: {} } }, shapeCatalog)
    : parseDesign(text, shapeCatalog);

  if (!result.ok) {
    // The design on screen is untouched, which is why this is a notice and not
    // an error: nothing has broken, the file was simply not usable.
    showNotice(`${file.name} was not loaded. ${result.problem}`);
    return;
  }
  clearError();
  noteEl.textContent = `Opened ${file.name}`;
  showDesign(result.design);
});

/**
 * Describe a part, have Claude write the design, load it like an opened file.
 *
 * The result goes through the same confirmation New does, because it replaces
 * the current design just as completely — and through the same validator a
 * file does, before it ever gets here (D58).
 */
/**
 * What the look-at-it round concluded, as a line above the assumptions.
 *
 * Worth saying out loud in every case. "Claude checked the rendering and
 * revised it" is the difference between a part that was got right first time
 * and one that was corrected — and when the round did not run at all, silence
 * would imply it had.
 */
function describeReview(review: ReviewOutcome | undefined): string {
  if (!review) return "";
  switch (review.verdict) {
    case "looks-right":
      return "**Claude looked at the result and thought it was right.**\n\n";
    case "revised":
      return `**Claude looked at the result and revised it:** ${review.critique}\n\n`;
    case "revision-failed":
      return (
        `**Claude wanted to change this** — ${review.critique} — **but its revision would ` +
        `not build** (${review.problem}), so the original is what you have.\n\n`
      );
    case "not-run":
      return `*The visual check did not run: ${review.why}.*\n\n`;
  }
}

/**
 * Show the printability report for the part on screen.
 *
 * Every check every time, including the ones that passed: "no overhang steeper
 * than 45°" is worth reading before a four-hour print, and a panel that only
 * ever listed problems would leave you wondering whether it had looked.
 *
 * Whether it is *open* is left alone deliberately. A rebuild happens on every
 * keystroke, and a panel that sprang open each time — or snapped shut while
 * being read — would be unusable.
 */
function showPrintability(report: PrintReport): void {
  printabilitySummary.textContent = summarise(report);
  printabilityEl.dataset.worst = report.worst;

  printabilityChecks.replaceChildren(
    ...report.checks.map((check) => {
      const item = document.createElement("li");
      item.dataset.severity = check.severity;
      // textContent, not innerHTML: these messages are assembled from the
      // part's own numbers, and a filename could be in one of them.
      item.textContent = check.message;
      return item;
    }),
  );
  printabilityEl.hidden = false;
}

/** What the generation cost, from the tokens the API reported. */
function showCost(usage: { inputTokens: number; outputTokens: number }[]): void {
  if (usage.length === 0) {
    aiCost.textContent = "";
    return;
  }
  aiCost.textContent = describeCost(totalUsage(usage), usage.length);
}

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
  if (!lanes.controls) return;

  const description = aiDescription.value;
  aiGenerateButton.disabled = true;
  // Last run's replies are about last run's question.
  aiDetails.hidden = true;
  aiDetails.open = false;
  aiRaw.textContent = "";
  // Said before the first request, not after: a generation takes seconds, and
  // a button that just goes quiet looks broken.
  const say = (text: string, kind: "working" | "assumptions" | "error"): void => {
    /*
     * Claude's note is prose it wrote, and it writes Markdown — `**Height:**`
     * and bullet lists. Rendered as elements rather than shown with its
     * asterisks on screen, and built as nodes rather than as markup, because
     * the text is not ours (D87).
     *
     * Our own messages are plain and go in as text.
     */
    if (kind === "assumptions") {
      renderNote(aiMessage, text);
    } else {
      aiMessage.replaceChildren(document.createTextNode(text));
    }
    aiMessage.dataset.kind = kind;
  };
  say("Asking Claude…", "working");

  try {
    const outcome = await generateDesign({
      description,
      isDev: import.meta.env.DEV,
      tryScript,
      renderViews: viewsOfScript,
      onAttempt: (attempt) =>
        say(
          attempt === 1
            ? "Asking Claude…"
            : "The first script did not build. Sending the reason back for one retry…",
          "working",
        ),
    });

    showCost(outcome.usage);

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
    // Claude writes scripts now (D74), so this may also be a change of lane.
    showDesign(outcome.design);
    say(describeReview(outcome.review) + outcome.assumptions, "assumptions");
  } finally {
    aiGenerateButton.disabled = false;
  }
});

newButton.addEventListener("click", () => {
  if (!lanes.controls) return;
  if (!window.confirm("Start a new design? The current one will be replaced.")) return;
  clearError();
  noteEl.textContent = "";
  lanes.controls?.reset();
});

exportButton.disabled = true;
exportButton.addEventListener("click", () => {
  const design = lanes.controls?.current();
  if (!design) return;
  exportButton.disabled = true;
  noteEl.textContent = "Exporting…";
  expectAnswer(EXPORT_TIMEOUT_MS, () => {
    noteEl.textContent = "";
    showError(
      "The export did not finish",
      new Error(
        `Tessellating this part for export took longer than ${Math.round(EXPORT_TIMEOUT_MS / 1000)} seconds, ` +
          "so the kernel was stopped and restarted. Very fine curved detail is the usual cause.",
      ),
    );
    restartWorker();
  });
  /*
   * Trusted as far as the kernel's door and no further.
   *
   * The value comes from a <select> this file wrote, so in practice it is one
   * of three strings. `isExportFormat` is there because "in practice" is not a
   * guarantee — an extension, a stale cached page, or a future fourth option
   * added to the markup and nowhere else would all send something the worker
   * would then switch on and fall through.
   */
  const format = exportFormat.value;
  if (!isExportFormat(format)) {
    noteEl.textContent = "";
    clearWatchdog();
    showError("Could not export", new Error(`Unknown export format "${format}".`));
    exportButton.disabled = false;
    return;
  }
  worker.postMessage({ type: "export", format, design } satisfies WorkerRequest);
});

function onWorkerMessage(event: MessageEvent<WorkerResponse>): void {
  const message = event.data;
  // Any answer at all means the kernel is alive, including a refusal.
  clearWatchdog();

  // A rehearsal's answer belongs to whoever asked for it, and to nothing else
  // on the page — no status line, no viewport, no export button.
  if (message.type === "scriptMeshed") {
    pendingMeshes.get(message.requestId)?.(message.mesh ?? null);
    return;
  }

  if (message.type === "scriptTried") {
    pendingTrials.get(message.requestId)?.(
      message.ok ? { ok: true } : { ok: false, problem: message.problem ?? "It did not build." },
    );
    return;
  }

  switch (message.type) {
    case "ready": {
      shapeCatalog = message.catalog;

      // A restart after a runaway script: the sidebar still holds the design
      // that caused it, and rebuilding the UI would throw away the script the
      // user is about to fix.
      if (kernelStarted) {
        statusEl.textContent = "Kernel restarted";
        break;
      }
      kernelStarted = true;
      statusEl.textContent = "Kernel ready";

      // Pick up where they left off, unless the slot is empty or damaged.
      const restored = restoreAutosave(shapeCatalog, window.localStorage);
      if (restored.status === "unreadable") {
        showNotice(
          `Your last design could not be restored, so this is a fresh one. ${restored.problem}`,
        );
      }
      const initialDesign =
        restored.status === "restored" ? restored.design : defaultDesign(shapeCatalog);

      showDesign(initialDesign);
      const design = lanes.controls?.current();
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
      const advice = bedAdvice(message.sizeMm, message.footprint);
      if (advice) {
        showNotice(advice);
        bedAdviceShowing = true;
      } else if (bedAdviceShowing) {
        clearError();
        bedAdviceShowing = false;
      }

      showPrintability(message.printability);

      statusEl.textContent = `${formatVolume(message.volumeMm3)} · ${describeSize(message.sizeMm)}`;
      statusEl.dataset.state = "done";
      lastBuildSucceeded = true;
      exportButton.disabled = !formValid;

      // A script's declared parameters and its notes only exist once it has
      // run, so the sidebar's controls follow the build rather than leading it.
      if (message.declared) lanes.controls?.showRun?.(message.declared, message.notes ?? []);
      break;
    }
    case "exported":
      try {
        download(message.filename, message.bytes, message.mime);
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
    case "error": {
      noteEl.textContent = "";
      // The viewport is deliberately left alone in every case: the last design
      // that did build stays on screen, so the message has something to be read
      // against.
      const whileExporting = message.during === "export";
      if (message.kind === "refusal") {
        if (whileExporting) showExportRefusal(message.message);
        else showRefusal(message.message);
      } else {
        if (message.stack) console.error(message.stack);
        showError(whileExporting ? "Export failed" : "Kernel error", new Error(message.message));
      }

      if (whileExporting) {
        /*
         * The design is untouched by a failed export, so it keeps everything it
         * had: its volume in the status line, and its Export button. Leaving
         * the button disabled was the bug — a blended part offered as STEP is
         * refused, and the obvious next move is to pick 3MF and press it again
         * (D92).
         */
        exportButton.disabled = !formValid || !lastBuildSucceeded;
      } else {
        lastBuildSucceeded = false;
        exportButton.disabled = true;
      }
      break;
    }
  }
}

/*
 * The kernel has to turn up. Twenty-three megabytes of WebAssembly is a slow
 * first load, but not an endless one — and a page that says "Loading kernel…"
 * for ever is the failure this app spent a milestone learning to avoid.
 */
expectAnswer(KERNEL_LOAD_TIMEOUT_MS, () => {
  showError(
    "The geometry kernel did not load",
    new Error(
      `Nothing arrived from the kernel within ${Math.round(KERNEL_LOAD_TIMEOUT_MS / 1000)} seconds. ` +
        "It is a 23 MB WebAssembly download on the first run, so a slow connection can do " +
        "this — reloading the page is the first thing to try. If it happens again, check " +
        "this tab's console and the terminal running the dev server.",
    ),
  );
});
