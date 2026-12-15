/**
 * The sidebar, mounted for real, in a DOM.
 *
 * @vitest-environment happy-dom
 *
 * `lanes.test.ts` drives the switcher with stub controls and proves the logic.
 * It passed while the real page still showed an item list beside a lofted shoe
 * — because the gap was not in the logic, it was in what the *real* factories
 * do when they are asked to mount. Stubs cannot find that, by construction.
 *
 * So this file wires the real `createLaneSwitcher` to the real
 * `createDesignControls` and `createScriptControls`, in a real document, and
 * asks what a person would ask: **what is in the sidebar now?**
 *
 * A DOM library is a dependency and a second implementation of a browser to be
 * subtly wrong about, which is why D43 declined one for parsing. This is the
 * case it was wrong to decline for: the question *is* about the DOM, two UI
 * wiring bugs have now reached AK's screen with a green suite behind them, and
 * no amount of string matching answers "is the item list still there".
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createLaneSwitcher } from "./lanes";
import type { LaneControls, LaneKind } from "./lanes";
import { createDesignControls } from "./designControls";
import { createScriptControls } from "./scriptControls";
import { createMeshControls } from "./meshControls";
import { DESIGN_VERSION, defaultDesign, newItem } from "../design";
import type { Design, ItemDesign, MeshDesign, ScriptDesign } from "../design";
import { catalog } from "../shapes/shapeLibrary";

/*
 * The real catalogue. It imports replicad, which is fine here: `catalog()`
 * only reads the declared parameter specs, and no geometry is built.
 */
const CATALOG = catalog();

const scriptDesign = (source: string): ScriptDesign => ({
  version: DESIGN_VERSION,
  script: { source, params: {} },
});

/** A realistic script, close to what `samples/shoe-sole.js` opens as. */
const SOLE_SOURCE = `const length = param("length", 285, { min: 200, max: 340 });
const sections = [];
for (let i = 0; i <= 6; i++) {
  sections.push({ profile: rect(40 + i, 12), at: (i / 6) * length, offset: [i, 0] });
}
return loft(sections, { axis: "X" });
`;

/** The real sidebar, wired exactly as `main.ts` wires it. */
function mountSidebar() {
  document.body.innerHTML = `
    <div id="lane-tabs">
      <button id="lane-shapes" type="button" aria-pressed="true">Shapes</button>
      <button id="lane-script" type="button" aria-pressed="false">Script</button>
    </div>
    <div id="controls"></div>
  `;
  const controlsEl = document.querySelector<HTMLElement>("#controls")!;
  const shapesTab = document.querySelector<HTMLElement>("#lane-shapes")!;
  const scriptTab = document.querySelector<HTMLElement>("#lane-script")!;

  const changes: Design[] = [];

  const lanes = createLaneSwitcher({
    host: {
      clear: () => controlsEl.replaceChildren(),
      setActiveTab: (kind: LaneKind) => {
        shapesTab.setAttribute("aria-pressed", String(kind === "shapes"));
        scriptTab.setAttribute("aria-pressed", String(kind === "script"));
      },
    },
    makeItemControls: (design): LaneControls => {
      const items = createDesignControls(controlsEl, {
        catalog: CATALOG,
        initialDesign: design,
        onChange: (next) => changes.push(next),
        onValidityChange: () => undefined,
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
    makeMeshControls: (design): LaneControls => {
      const mesh = createMeshControls(controlsEl, {
        initialDesign: design,
        onChange: () => undefined,
        onReset: () => undefined,
        onUseInScript: () => undefined,
      });
      return {
        kind: "mesh",
        current: () => mesh.current(),
        replace: (next) => mesh.replace(next as MeshDesign),
        reset: () => mesh.replace(design),
        notify: (text) => mesh.notify(text),
        destroy: () => mesh.destroy(),
      };
    },
    makeScriptControls: (design): LaneControls => {
      const script = createScriptControls(controlsEl, {
        initialDesign: design,
        onChange: (next) => changes.push(next),
        onValidityChange: () => undefined,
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

  return { lanes, controlsEl, shapesTab, scriptTab, changes };
}

/** What a person would say is in the sidebar. */
function showing(controlsEl: HTMLElement): "shapes" | "script" | "nothing" {
  if (controlsEl.querySelector("#script-source")) return "script";
  if (controlsEl.querySelector("#item-list")) return "shapes";
  return "nothing";
}

describe("opening a script while the shapes lane is showing", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("puts the script editor in the sidebar, and takes the item list out", () => {
    /*
     * AK's repro, as nearly as it can be had without a browser: New, then Open
     * a `.js` file. What he saw was the item list still reading "1. Box".
     */
    const { lanes, controlsEl, shapesTab, scriptTab } = mountSidebar();

    lanes.apply(defaultDesign(CATALOG));
    expect(showing(controlsEl)).toBe("shapes");
    expect(controlsEl.textContent).toContain("Box");

    lanes.apply(scriptDesign(SOLE_SOURCE));

    expect(showing(controlsEl)).toBe("script");
    expect(controlsEl.querySelector("#item-list")).toBeNull();
    expect(controlsEl.textContent).not.toContain("1. Box");
    expect(shapesTab.getAttribute("aria-pressed")).toBe("false");
    expect(scriptTab.getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the script's own source in the editor, not a leftover", () => {
    const { lanes, controlsEl } = mountSidebar();
    lanes.apply(defaultDesign(CATALOG));
    lanes.apply(scriptDesign(SOLE_SOURCE));

    const editor = controlsEl.querySelector<HTMLTextAreaElement>("#script-source");
    expect(editor).not.toBeNull();
    expect(editor?.value).toBe(SOLE_SOURCE);
  });

  it("goes back to the item list, and takes the editor out", () => {
    const { lanes, controlsEl, shapesTab } = mountSidebar();
    lanes.apply(scriptDesign(SOLE_SOURCE));
    expect(showing(controlsEl)).toBe("script");

    lanes.apply(defaultDesign(CATALOG));

    expect(showing(controlsEl)).toBe("shapes");
    expect(controlsEl.querySelector("#script-source")).toBeNull();
    expect(shapesTab.getAttribute("aria-pressed")).toBe("true");
  });

  it("never leaves both lanes in the sidebar at once", () => {
    // The failure mode in one assertion: whatever else is true, the sidebar
    // holds one lane's controls, never two.
    const { lanes, controlsEl } = mountSidebar();
    const designs: Design[] = [
      defaultDesign(CATALOG),
      scriptDesign(SOLE_SOURCE),
      { version: DESIGN_VERSION, items: [newItem("cylinder", { diameter: 20, height: 40 })] },
      scriptDesign("return sphere(20);"),
    ];
    for (const design of designs) {
      lanes.apply(design);
      const hasEditor = controlsEl.querySelector("#script-source") !== null;
      const hasList = controlsEl.querySelector("#item-list") !== null;
      expect(hasEditor !== hasList, "exactly one lane should be mounted").toBe(true);
    }
  });

  it("reports the design the sidebar is actually showing", () => {
    // `current()` is what Save and Export read. If it disagreed with what is on
    // screen, those would act on something the user cannot see.
    const { lanes } = mountSidebar();
    lanes.apply(defaultDesign(CATALOG));
    const sole = scriptDesign(SOLE_SOURCE);
    lanes.apply(sole);
    expect(lanes.controls?.current()).toEqual(sole);
  });
});

describe("the script editor, mounted", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("shows the parameters a run declared", () => {
    const { lanes, controlsEl } = mountSidebar();
    lanes.apply(scriptDesign(SOLE_SOURCE));

    lanes.controls?.showRun?.(
      [{ key: "length", label: "Last length", value: 285, default: 285, min: 200, max: 340 }],
      ["Lofted through 7 stations."],
    );

    const input = controlsEl.querySelector<HTMLInputElement>("#script-param-length");
    expect(input).not.toBeNull();
    expect(input?.value).toBe("285");
    expect(controlsEl.querySelector("#script-notes")?.textContent).toContain("7 stations");
  });

  it("carries the API reference, built from the documented surface", () => {
    const { lanes, controlsEl } = mountSidebar();
    lanes.apply(scriptDesign(SOLE_SOURCE));
    const help = controlsEl.querySelector("#script-help");
    expect(help?.textContent).toContain("loft(");
    expect(help?.textContent).toContain("Millimetres everywhere");
  });
});

describe("the self-check that asks the DOM instead of assuming", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  /** The real mismatch check, as `main.ts` defines it. */
  const describeMismatch = (controlsEl: HTMLElement) => (kind: LaneKind): string | null => {
    const wanted = kind === "script" ? "#script-source" : "#item-list";
    const stale = kind === "script" ? "#item-list" : "#script-source";
    if (!controlsEl.querySelector(wanted)) return `the sidebar has no ${wanted} in it`;
    if (controlsEl.querySelector(stale)) return `the sidebar still holds ${stale}`;
    return null;
  };

  it("passes when the sidebar really does hold the lane", () => {
    const { lanes, controlsEl } = mountSidebar();
    expect(describeMismatch(controlsEl)("shapes")).not.toBeNull();
    lanes.apply(defaultDesign(CATALOG));
    expect(describeMismatch(controlsEl)("shapes")).toBeNull();
    lanes.apply(scriptDesign(SOLE_SOURCE));
    expect(describeMismatch(controlsEl)("script")).toBeNull();
  });

  it("catches exactly the symptom AK reported", () => {
    /*
     * An item list left in the sidebar while the switcher believes the script
     * lane is mounted. Reproduced by giving the switcher a host that does not
     * really clear, which is the shape of any bug that would leave the old lane
     * behind — whatever its cause.
     */
    document.body.innerHTML = `<div id="controls"></div>`;
    const controlsEl = document.querySelector<HTMLElement>("#controls")!;

    const lanes = createLaneSwitcher({
      host: {
        // Deliberately broken: the sidebar is never emptied.
        clear: () => undefined,
        setActiveTab: () => undefined,
        describeMismatch: describeMismatch(controlsEl),
      },
      makeItemControls: (design) => {
        const items = createDesignControls(controlsEl, {
          catalog: CATALOG,
          initialDesign: design,
          onChange: () => undefined,
          onValidityChange: () => undefined,
        });
        return {
          kind: "shapes",
          current: () => items.current(),
          replace: (next) => items.replace(next as ItemDesign),
          reset: () => items.reset(),
          notify: () => undefined,
          // Deliberately does not take itself down either. The controls' own
          // `destroy` clears the container as well as the host's `clear` does,
          // so a host that merely forgets to clear is not enough to reproduce
          // the symptom — which is worth knowing: two independent mechanisms
          // empty the sidebar, and both have to fail.
          destroy: () => undefined,
        };
      },
      makeMeshControls: (design) => {
        const mesh = createMeshControls(controlsEl, {
          initialDesign: design,
          onChange: () => undefined,
          onReset: () => undefined,
          onUseInScript: () => undefined,
        });
        return {
          kind: "mesh" as const,
          current: () => mesh.current(),
          replace: (next: Design) => mesh.replace(next as MeshDesign),
          reset: () => mesh.replace(design),
          notify: () => undefined,
          destroy: () => mesh.destroy(),
        };
      },
      makeScriptControls: (design) => {
        const script = createScriptControls(controlsEl, {
          initialDesign: design,
          onChange: () => undefined,
          onValidityChange: () => undefined,
        });
        return {
          kind: "script",
          current: () => script.current(),
          replace: (next) => script.replace(next as ScriptDesign),
          reset: () => script.reset(),
          notify: () => undefined,
          destroy: () => script.destroy(),
        };
      },
    });

    lanes.apply(defaultDesign(CATALOG));
    // The item list is still there, because this host does not clear. The
    // switcher must notice rather than carry on believing itself.
    let thrown: unknown;
    try {
      lanes.apply(scriptDesign(SOLE_SOURCE));
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error | undefined)?.message).toMatch(/sidebar does not match the design on screen/);
    expect((thrown as Error | undefined)?.message).toMatch(/still holds #item-list/);

    // And it is left believing nothing, rather than believing the lane it just
    // disproved — otherwise the next apply would `replace` on a lane that is
    // not there, which is the original bug by another route.
    expect(lanes.kind).toBeNull();
  });

  it("catches a lane that did not mount at all", () => {
    document.body.innerHTML = `<div id="controls"></div>`;
    const controlsEl = document.querySelector<HTMLElement>("#controls")!;
    const lanes = createLaneSwitcher({
      host: {
        clear: () => controlsEl.replaceChildren(),
        setActiveTab: () => undefined,
        describeMismatch: describeMismatch(controlsEl),
      },
      // A factory that builds nothing — the other way this can go wrong.
      makeItemControls: () => ({
        kind: "shapes",
        current: () => null,
        replace: () => undefined,
        reset: () => undefined,
        notify: () => undefined,
        destroy: () => undefined,
      }),
      makeScriptControls: () => ({
        kind: "script",
        current: () => null,
        replace: () => undefined,
        reset: () => undefined,
        notify: () => undefined,
        destroy: () => undefined,
      }),
      makeMeshControls: () => ({
        kind: "mesh",
        current: () => null,
        replace: () => undefined,
        reset: () => undefined,
        notify: () => undefined,
        destroy: () => undefined,
      }),
    });
    expect(() => lanes.apply(defaultDesign(CATALOG))).toThrow(/has no #item-list in it/);
  });
});
