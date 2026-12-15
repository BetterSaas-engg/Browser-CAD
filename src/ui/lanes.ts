/**
 * Which sidebar is on screen, and keeping it honest about what it shows.
 *
 * Three lanes share one slot: shapes assembled from the library, a script
 * (D73), or a mesh imported from a file (D93). The page needs to put the right one up for whatever design arrives —
 * from a file, from the autosave, from Claude, from New — and the rule is the
 * one AK stated after finding it broken: **the sidebar must never show a design
 * that is not the one in the viewport.**
 *
 * The first version of this lived in `main.ts` and tracked the current lane in
 * its own variable, next to the controls it had mounted. Two sources of truth
 * for one fact: if anything ever set one without the other, the sidebar and the
 * screen would disagree, and the symptom — an item list reading "1. Box" beside
 * a viewport showing a lofted shoe — is exactly that. So the variable is gone.
 * The mounted controls say what kind they are, `replace` refuses a design of the
 * wrong kind outright, and there is nothing left to drift.
 *
 * Extracted from `main.ts` so it can be tested at all. `main.ts` cannot: it
 * opens a WebGL context and a Web Worker the moment it is imported. Here the
 * two factories and the elements are parameters, so a test drives the whole
 * thing with stubs and no DOM library (the reasoning of D43).
 */
import { isMeshDesign, isScriptDesign } from "../design";
import type { Design, ItemDesign, MeshDesign, ScriptDesign } from "../design";

export type LaneKind = "shapes" | "script" | "mesh";

/** One parameter a running script asked the sidebar to show. */
export interface DeclaredParamView {
  key: string;
  label: string;
  value: number;
  default: number;
  min: number;
  max: number;
}

/**
 * What the page needs of whichever sidebar is up.
 *
 * `kind` is the important member. It is what the mounted controls *are*, so
 * nothing has to remember it separately.
 */
export interface LaneControls {
  kind: LaneKind;
  current(): Design | null;
  replace(design: Design): void;
  reset(): void;
  notify(text: string): void;
  destroy(): void;
  /** Only the script lane has anything to show from a run. */
  showRun?(declared: DeclaredParamView[], notes: string[]): void;
}

/** Just the part of an element this needs, so a test can pass a stub. */
export interface LaneHost {
  /** The sidebar's content area, emptied before a lane is mounted. */
  clear(): void;
  /** Light up the tab for the lane that is now showing. */
  setActiveTab(kind: LaneKind): void;
  /**
   * What is wrong with what the sidebar actually contains, or null if it holds
   * the lane it should.
   *
   * Asked after every mount, and the answer is checked. This exists because the
   * logic in this module was right, its tests passed, and the page was still
   * wrong — so "the switcher believes the script lane is mounted" and "the
   * sidebar contains a script editor" are now two separate questions, and the
   * second one is asked of the DOM rather than inferred from the first.
   *
   * Optional, so a test may leave it out when it is not what is being tested.
   */
  describeMismatch?(kind: LaneKind): string | null;
}

export interface LaneOptions {
  host: LaneHost;
  makeItemControls(design: ItemDesign): LaneControls;
  makeScriptControls(design: ScriptDesign): LaneControls;
  makeMeshControls(design: MeshDesign): LaneControls;
}

export interface LaneSwitcher {
  /** What is mounted now, or null before anything has been. */
  readonly kind: LaneKind | null;
  /** The mounted controls, or null. */
  readonly controls: LaneControls | null;
  /**
   * Show a design, mounting the other lane if this is not the kind on screen.
   *
   * The single way a whole design reaches the sidebar. Every caller — Open, the
   * autosave, Claude, New, the lane buttons — goes through here, so none of them
   * has to think about which sidebar is up.
   */
  apply(design: Design): void;
}

export function createLaneSwitcher({
  host,
  makeItemControls,
  makeScriptControls,
  makeMeshControls,
}: LaneOptions): LaneSwitcher {
  let mounted: LaneControls | null = null;

  const kindOf = (design: Design): LaneKind =>
    isScriptDesign(design) ? "script" : isMeshDesign(design) ? "mesh" : "shapes";

  function mount(design: Design): void {
    // Timers first: a pending debounce in the outgoing lane would otherwise
    // fire a change for a design that is no longer on screen.
    mounted?.destroy();
    host.clear();

    const made = isScriptDesign(design)
      ? makeScriptControls(design)
      : isMeshDesign(design)
        ? makeMeshControls(design)
        : makeItemControls(design as ItemDesign);

    if (made.kind !== kindOf(design)) {
      // A factory that returns the wrong kind would reintroduce exactly the
      // disagreement this module exists to prevent, so it is caught here rather
      // than discovered on screen.
      throw new Error(
        `Internal: the ${kindOf(design)} lane mounted controls calling themselves "${made.kind}".`,
      );
    }

    /*
     * Check before believing it, rather than after.
     *
     * Everything above is bookkeeping: it ends with this module *believing* a
     * lane is mounted. Whether the sidebar actually contains that lane's
     * controls is a different question, and the only one that matters to
     * somebody looking at the screen — so it is asked, of the DOM, every time.
     *
     * The order matters, and the first version got it wrong: it recorded the
     * new controls and *then* checked, so a failed check left the switcher
     * holding a belief it had just disproved — and the next `apply` would call
     * `replace` on a lane that was not there, quietly. On a failure the
     * switcher now holds nothing, so the next attempt mounts afresh.
     */
    const mismatch = host.describeMismatch?.(made.kind) ?? null;
    if (mismatch !== null) {
      mounted = null;
      throw new Error(
        `The sidebar does not match the design on screen: mounted the ${made.kind} lane, ` +
          `but ${mismatch}. This is a bug in browser-cad — please report what you did.`,
      );
    }

    mounted = made;
    host.setActiveTab(made.kind);
  }

  return {
    get kind() {
      return mounted?.kind ?? null;
    },
    get controls() {
      return mounted;
    },
    apply(design: Design): void {
      if (mounted === null || mounted.kind !== kindOf(design)) {
        mount(design);
        return;
      }
      mounted.replace(design);
    },
  };
}
