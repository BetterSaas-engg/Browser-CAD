/**
 * Which sidebar is on screen, and keeping it honest about what it shows.
 *
 * Two lanes share one slot: shapes assembled from the library, or a script
 * (D73). The page needs to put the right one up for whatever design arrives —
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
import { isScriptDesign } from "../design";
import type { Design, ItemDesign, ScriptDesign } from "../design";

export type LaneKind = "shapes" | "script";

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
}

export interface LaneOptions {
  host: LaneHost;
  makeItemControls(design: ItemDesign): LaneControls;
  makeScriptControls(design: ScriptDesign): LaneControls;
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
}: LaneOptions): LaneSwitcher {
  let mounted: LaneControls | null = null;

  const kindOf = (design: Design): LaneKind => (isScriptDesign(design) ? "script" : "shapes");

  function mount(design: Design): void {
    // Timers first: a pending debounce in the outgoing lane would otherwise
    // fire a change for a design that is no longer on screen.
    mounted?.destroy();
    host.clear();

    const made = isScriptDesign(design)
      ? makeScriptControls(design)
      : makeItemControls(design as ItemDesign);

    if (made.kind !== kindOf(design)) {
      // A factory that returns the wrong kind would reintroduce exactly the
      // disagreement this module exists to prevent, so it is caught here rather
      // than discovered on screen.
      throw new Error(
        `Internal: the ${kindOf(design)} lane mounted controls calling themselves "${made.kind}".`,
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
