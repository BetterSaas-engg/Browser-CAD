/**
 * The sidebar must never show a design that is not the one on screen.
 *
 * AK's words, after opening `shoe-sole.js` and finding the item list still
 * reading "1. Box" beside a viewport showing the lofted sole. These are the
 * tests that make the rule checkable: no DOM library, because the host and the
 * two factories are parameters and stubs answer the question exactly (D43's
 * reasoning).
 */
import { describe, expect, it, vi } from "vitest";
import { createLaneSwitcher } from "./lanes";
import type { LaneControls, LaneKind } from "./lanes";
import { DESIGN_VERSION, defaultScriptDesign, newItem } from "../design";
import type { Design, ItemDesign, ScriptDesign } from "../design";

const itemDesign = (shapeId = "box"): ItemDesign => ({
  version: DESIGN_VERSION,
  items: [newItem(shapeId, { width: 40, depth: 30, height: 20 })],
});

const scriptDesign = (source = "return box(1, 1, 1);"): ScriptDesign => ({
  version: DESIGN_VERSION,
  script: { source, params: {} },
});

/**
 * A stand-in for a mounted sidebar, which records what it was asked to show.
 *
 * `shown` is the whole point: it is what a person would be looking at, so the
 * tests can assert that it matches the design that went in.
 */
interface StubControls extends LaneControls {
  shown: Design;
  destroyed: boolean;
}

function stubControls(kind: LaneKind, initial: Design): StubControls {
  const controls: StubControls = {
    kind,
    shown: initial,
    destroyed: false,
    current: () => controls.shown,
    replace: (next: Design) => {
      controls.shown = next;
    },
    reset: vi.fn(),
    notify: vi.fn(),
    destroy: () => {
      controls.destroyed = true;
    },
  };
  return controls;
}

/** A switcher with stub factories, and a record of what happened to the host. */
function harness() {
  const host = { cleared: 0, activeTab: null as LaneKind | null };
  const made: ReturnType<typeof stubControls>[] = [];

  const switcher = createLaneSwitcher({
    host: {
      clear: () => {
        host.cleared += 1;
      },
      setActiveTab: (kind) => {
        host.activeTab = kind;
      },
    },
    makeItemControls: (design) => {
      const controls = stubControls("shapes", design);
      made.push(controls);
      return controls;
    },
    makeScriptControls: (design) => {
      const controls = stubControls("script", design);
      made.push(controls);
      return controls;
    },
    makeMeshControls: (design) => {
      const controls = stubControls("mesh", design);
      made.push(controls);
      return controls;
    },
  });

  return { switcher, host, made };
}

describe("mounting a lane", () => {
  it("starts with nothing", () => {
    const { switcher } = harness();
    expect(switcher.kind).toBeNull();
    expect(switcher.controls).toBeNull();
  });

  it("mounts the shapes lane for an item design", () => {
    const { switcher, host } = harness();
    switcher.apply(itemDesign());
    expect(switcher.kind).toBe("shapes");
    expect(host.activeTab).toBe("shapes");
  });

  it("mounts the script lane for a script design", () => {
    const { switcher, host } = harness();
    switcher.apply(scriptDesign());
    expect(switcher.kind).toBe("script");
    expect(host.activeTab).toBe("script");
  });
});

describe("opening a script while the shapes lane is showing", () => {
  /*
   * The bug, exactly as AK hit it: Open a `.js` file with the item editor up.
   * What he saw was the viewport rebuild while the sidebar carried on showing
   * the box.
   */
  it("switches to the script lane and shows the script", () => {
    const { switcher, host } = harness();
    switcher.apply(itemDesign());
    const sole = scriptDesign("return loft([{profile: rect(10,10), at: 0}], {axis: 'X'});");

    switcher.apply(sole);

    expect(switcher.kind).toBe("script");
    expect(host.activeTab).toBe("script");
    expect(switcher.controls?.current()).toEqual(sole);
  });

  it("takes the item editor down, timers and all", () => {
    const { switcher, made } = harness();
    switcher.apply(itemDesign());
    const items = made[0];
    switcher.apply(scriptDesign());
    // A pending debounce in the old lane would otherwise fire a change for a
    // design that is no longer on screen.
    expect(items.destroyed).toBe(true);
  });

  it("empties the sidebar before mounting the new one", () => {
    const { switcher, host } = harness();
    switcher.apply(itemDesign());
    expect(host.cleared).toBe(1);
    switcher.apply(scriptDesign());
    expect(host.cleared).toBe(2);
  });

  it("switches back the other way too", () => {
    const { switcher, host } = harness();
    switcher.apply(scriptDesign());
    switcher.apply(itemDesign());
    expect(switcher.kind).toBe("shapes");
    expect(host.activeTab).toBe("shapes");
  });
});

describe("what the sidebar is showing", () => {
  it("always holds the design that was last applied", () => {
    // The rule, asserted directly, over every combination of transitions.
    const { switcher } = harness();
    const designs: Design[] = [
      itemDesign("box"),
      itemDesign("cylinder"),
      scriptDesign("return box(1,1,1);"),
      scriptDesign("return sphere(10);"),
      itemDesign("sphere"),
      defaultScriptDesign(),
    ];
    for (const design of designs) {
      switcher.apply(design);
      expect(switcher.controls?.current()).toEqual(design);
      expect(switcher.kind).toBe("script" in design ? "script" : "shapes");
    }
  });

  it("replaces in place when the kind has not changed, rather than remounting", () => {
    // Remounting on every change would throw away the editor's scroll position,
    // its caret, and the parameter boxes — so same-kind changes stay in place.
    const { switcher, host, made } = harness();
    switcher.apply(scriptDesign("return box(1,1,1);"));
    switcher.apply(scriptDesign("return box(2,2,2);"));
    expect(made).toHaveLength(1);
    expect(host.cleared).toBe(1);
    expect(switcher.controls?.current()).toEqual(scriptDesign("return box(2,2,2);"));
  });
});

describe("the guard against the bug coming back", () => {
  it("refuses controls that call themselves the wrong kind", () => {
    /*
     * The failure this module exists to prevent is the sidebar and the screen
     * disagreeing. A factory that returned the wrong kind would recreate it
     * silently, so it is an error here rather than a surprise later.
     */
    const switcher = createLaneSwitcher({
      host: { clear: () => undefined, setActiveTab: () => undefined },
      // Deliberately wrong: the script factory hands back shapes controls.
      makeItemControls: (design) => stubControls("shapes", design),
      makeScriptControls: (design) => stubControls("shapes", design),
      makeMeshControls: (design) => stubControls("mesh", design),
    });
    expect(() => switcher.apply(scriptDesign())).toThrow(/calling themselves "shapes"/);
  });
});
