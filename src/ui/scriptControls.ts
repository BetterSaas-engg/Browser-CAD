/**
 * The script sidebar: the code, the parameters it declares, and its notes.
 *
 * The counterpart to `designControls.ts`. The page puts exactly one of the two
 * on screen, so neither needs to know the other exists — they only have to
 * offer the same handful of methods.
 *
 * Nothing here knows any geometry. The script is text until the worker runs it,
 * and the parameters are whatever the last successful run said it declared.
 */
import { defaultScriptDesign } from "../design";
import type { ScriptDesign } from "../design";
import { API_GROUPS, SCRIPT_CONVENTIONS } from "../script/apiDocs";
import { MAX_SCRIPT_CHARACTERS } from "../script/sandbox";

/**
 * Longer than the item lane's 350 ms.
 *
 * Typing code produces long stretches of text that is not yet valid — a half
 * written `.fillet(` — and every one of those is a refusal in the panel. Waiting
 * a beat longer means fewer of them go past.
 */
const DEBOUNCE_MS = 700;

/** One parameter the running script asked the sidebar to show. */
export interface DeclaredParamView {
  key: string;
  label: string;
  value: number;
  default: number;
  min: number;
  max: number;
}

export interface ScriptControlsOptions {
  initialDesign: ScriptDesign;
  onChange(design: ScriptDesign): void;
  onValidityChange(valid: boolean): void;
  /**
   * Ask the page to attach a mesh file to this design.
   *
   * The page owns it because reading a file and repairing it is the page's job
   * (D93) and this module deliberately knows no geometry. What comes back is
   * the name the script should call it by, or null if nothing was attached.
   */
  onAttachMesh?(): Promise<string | null>;
}

export function createScriptControls(
  container: HTMLElement,
  { initialDesign, onChange, onValidityChange, onAttachMesh }: ScriptControlsOptions,
) {
  let design: ScriptDesign = structuredClone(initialDesign);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastValid = true;
  /** What the parameter controls were last built from, so they are not rebuilt
   *  on every run — that would steal focus from a box being typed in. */
  let paramSignature = "";

  // --- the code ------------------------------------------------------------
  const codeHeading = document.createElement("h2");
  codeHeading.textContent = "Script";

  const editor = document.createElement("textarea");
  editor.id = "script-source";
  editor.spellcheck = false;
  editor.autocapitalize = "off";
  editor.autocomplete = "off";
  editor.setAttribute("autocorrect", "off");
  editor.maxLength = MAX_SCRIPT_CHARACTERS;
  editor.value = design.script.source;
  editor.addEventListener("input", () => {
    design.script.source = editor.value;
    schedule(false);
  });
  /*
   * Tab inserts a tab rather than leaving the box.
   *
   * Normally hijacking Tab is an accessibility sin, because it traps keyboard
   * users. Here the box *is* a code editor and Tab is indentation — so Escape
   * then Tab moves on, which is the convention CodeMirror and friends use, and
   * the hint beneath says so.
   */
  editor.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    editor.value = `${editor.value.slice(0, start)}  ${editor.value.slice(end)}`;
    editor.selectionStart = editor.selectionEnd = start + 2;
    design.script.source = editor.value;
    schedule(false);
  });

  const editorHint = document.createElement("p");
  editorHint.className = "script-hint";
  editorHint.textContent = "Return a solid. Tab indents; press Escape first to move on.";

  // --- parameters ----------------------------------------------------------
  const paramsHeading = document.createElement("h2");
  paramsHeading.textContent = "Parameters";
  const paramsEl = document.createElement("div");
  paramsEl.id = "script-params";
  const paramsEmpty = document.createElement("p");
  paramsEmpty.className = "script-hint";
  paramsEmpty.textContent = "Call param(\"name\", 40) in the script to get a control here.";

  // --- attached meshes -----------------------------------------------------
  /*
   * What `importMesh` can pick up.
   *
   * Listed rather than left to be remembered: the name a script has to use is
   * the file name it was attached under, and getting it wrong is the one
   * mistake this feature invites. The list is the answer to "what do I type".
   */
  const meshesHeading = document.createElement("h2");
  meshesHeading.textContent = "Attached meshes";

  const meshList = document.createElement("ul");
  meshList.id = "script-meshes";

  const attachButton = document.createElement("button");
  attachButton.type = "button";
  attachButton.id = "script-attach";
  attachButton.className = "outline-import";
  attachButton.textContent = "Attach mesh";
  attachButton.title = "Bring in an STL or 3MF for importMesh() to use";
  attachButton.addEventListener("click", () => {
    if (!onAttachMesh) return;
    attachButton.disabled = true;
    void onAttachMesh()
      .then((name) => {
        if (name === null) return;
        // The page has put it in the design; this only has to show it and,
        // if the script does not mention it yet, say how to use it.
        renderMeshes();
        notesEl.textContent = `Attached "${name}". Use it with importMesh("${name}").`;
      })
      .finally(() => {
        attachButton.disabled = false;
      });
  });

  function renderMeshes(): void {
    const names = Object.keys(design.script.meshes ?? {});
    meshList.replaceChildren(
      ...names.map((name) => {
        const item = document.createElement("li");

        const label = document.createElement("code");
        label.textContent = `importMesh("${name}")`;
        item.append(label);

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "mesh-remove";
        remove.textContent = "Remove";
        remove.title = `Detach ${name} from this design`;
        remove.addEventListener("click", () => {
          const meshes = { ...(design.script.meshes ?? {}) };
          delete meshes[name];
          // Deleted rather than left empty, so a design with none looks exactly
          // as it did before any of this existed.
          if (Object.keys(meshes).length === 0) delete design.script.meshes;
          else design.script.meshes = meshes;
          renderMeshes();
          schedule(true);
        });
        item.append(remove);

        return item;
      }),
    );

    if (names.length === 0) {
      const empty = document.createElement("li");
      empty.className = "script-hint";
      empty.textContent = "None. Attach an STL or 3MF to use it with importMesh().";
      meshList.append(empty);
    }
  }

  // --- notes ---------------------------------------------------------------
  const notesEl = document.createElement("p");
  notesEl.id = "script-notes";

  // --- help ----------------------------------------------------------------
  const help = document.createElement("details");
  help.id = "script-help";
  const helpSummary = document.createElement("summary");
  helpSummary.textContent = "What a script can use";
  help.append(helpSummary, buildHelp());

  container.append(
    codeHeading,
    editor,
    editorHint,
    paramsHeading,
    paramsEl,
    meshesHeading,
    meshList,
    attachButton,
    notesEl,
    help,
  );
  renderMeshes();

  /** Tell the page the design changed, after a pause unless told otherwise. */
  function schedule(immediate: boolean): void {
    // A script is never "invalid" in the sense a number box is: whether it works
    // is only knowable by running it, and the worker reports that. So validity
    // here is only about the one thing the page can see without the kernel.
    const valid = editor.value.trim() !== "";
    if (valid !== lastValid) {
      lastValid = valid;
      onValidityChange(valid);
    }

    clearTimeout(timer);
    if (!valid) return;
    const snapshot = structuredClone(design);
    if (immediate) onChange(snapshot);
    else timer = setTimeout(() => onChange(snapshot), DEBOUNCE_MS);
  }

  /** Build one number box for a parameter the script declared. */
  function makeParamField(param: DeclaredParamView): HTMLElement {
    const label = document.createElement("label");
    label.className = "field";

    const caption = document.createElement("span");
    caption.textContent = param.label;

    const input = document.createElement("input");
    input.type = "number";
    input.step = "any";
    input.id = `script-param-${param.key}`;
    input.value = String(param.value);
    input.title = `${param.label} (${param.min} to ${param.max}, default ${param.default})`;

    const error = document.createElement("span");
    error.className = "field-error";

    input.addEventListener("input", () => {
      const value = Number(input.value);
      const bad =
        input.validity.badInput || input.value.trim() === ""
          ? "Required"
          : !Number.isFinite(value)
            ? "Must be a number"
            : value < param.min
              ? `Must be at least ${param.min}`
              : value > param.max
                ? `Must be at most ${param.max}`
                : null;
      error.textContent = bad ?? "";
      input.classList.toggle("invalid", bad !== null);
      if (bad !== null) return;
      design.script.params = { ...design.script.params, [param.key]: value };
      schedule(false);
    });

    label.append(caption, input, error);
    return label;
  }

  /**
   * Show what the last run declared and said.
   *
   * Only rebuilds the controls when the set of parameters has actually changed.
   * Repainting them on every run would snatch the caret out of the box being
   * typed in, since typing in one is what triggered the run.
   */
  function showRun(declared: DeclaredParamView[], notes: string[]): void {
    const signature = declared
      .map((p) => `${p.key}:${p.label}:${p.min}:${p.max}:${p.default}`)
      .join("|");
    if (signature !== paramSignature) {
      paramSignature = signature;
      paramsEl.replaceChildren(
        ...(declared.length === 0 ? [paramsEmpty] : declared.map(makeParamField)),
      );
    }

    // Values the script settled on — it may have ignored a stored one that no
    // longer fits its declared range — are written back so the design and the
    // boxes agree with what was actually built.
    const settled: Record<string, number> = {};
    for (const param of declared) {
      settled[param.key] = param.value;
      const input = paramsEl.querySelector<HTMLInputElement>(`#script-param-${param.key}`);
      if (input && document.activeElement !== input && Number(input.value) !== param.value) {
        input.value = String(param.value);
      }
    }
    design.script.params = settled;

    notesEl.textContent = notes.join("\n");
  }

  schedule(true);

  return {
    current(): ScriptDesign | null {
      return editor.value.trim() === "" ? null : structuredClone(design);
    },

    replace(next: ScriptDesign): void {
      design = structuredClone(next);
      editor.value = design.script.source;
      // Force the parameter controls to be rebuilt from the next run: the new
      // script almost certainly declares something different.
      paramSignature = " ";
      notesEl.textContent = "";
      schedule(true);
    },

    reset(): void {
      this.replace(defaultScriptDesign());
    },

    notify(text: string): void {
      notesEl.textContent = text;
    },

    showRun,

    destroy(): void {
      clearTimeout(timer);
      container.replaceChildren();
    },
  };
}

/** The API reference, built from the same data Claude's instructions use. */
function buildHelp(): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "script-help-body";

  const rules = document.createElement("ul");
  for (const line of SCRIPT_CONVENTIONS) {
    const li = document.createElement("li");
    li.textContent = line;
    rules.append(li);
  }
  wrapper.append(rules);

  for (const group of API_GROUPS) {
    const heading = document.createElement("h3");
    heading.textContent = group.title;
    wrapper.append(heading);

    const list = document.createElement("dl");
    for (const entry of group.entries) {
      const term = document.createElement("dt");
      term.textContent = entry.signature;
      const description = document.createElement("dd");
      description.textContent = entry.summary;
      list.append(term, description);
    }
    wrapper.append(list);
  }

  return wrapper;
}
