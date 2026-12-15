/**
 * Worker plumbing: pull the OpenCascade WebAssembly build off the main thread,
 * hand it to replicad, then build shapes on request. Nothing in here knows what
 * any shape is — that is the shape library.
 *
 * The worker also owns the library itself and sends the UI a plain-data
 * catalogue of it, so the UI never imports replicad.
 */
import { setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import wasmUrl from "replicad-opencascadejs/wasm?url";
import { buildDesign, buildScriptShape, toPartMesh } from "./build";
import { bodyDisplayMesh } from "../organic/body";
import { designStl } from "./stl";
import { catalog } from "../shapes/shapeLibrary";
import { loadBundledFonts } from "../shapes/bundledFonts";
import { loadManifold } from "../organic/loadManifold";
import { meshBuffers } from "../mesh";
import { isRefusal } from "../refusal";
import type { ShapeCatalogEntry } from "../shapes/shapeLibrary";
import type { Design } from "../design";
import type { PartMesh } from "../mesh";
import type { SizeMm } from "../printer";
import type { Footprint } from "../footprint";
import type { DeclaredParam } from "../script/api";

export type WorkerRequest =
  | { type: "build"; requestId: number; design: Design }
  | { type: "exportStl"; design: Design }
  /**
   * Does this script build? Asked before anything is applied.
   *
   * The page cannot answer it — only the worker has the kernel — and the answer
   * is what lets a generated script be retried with the real reason it failed
   * instead of being applied and breaking in front of the user (D75).
   */
  | { type: "tryScript"; requestId: number; source: string }
  /**
   * Build a script and send its mesh back without applying anything.
   *
   * The same rehearsal as `tryScript`, keeping the triangles instead of
   * throwing them away — so the page can photograph what a generated script
   * built for Claude to look at (D88) without paying for a second build.
   */
  | { type: "meshScript"; requestId: number; source: string };

/**
 * Why something did not happen.
 *
 * - `refusal` — the design asks for something that cannot be built, and the
 *   message says what and usually how to fix it. Nothing is broken.
 * - `failure` — the kernel or our own code fell over. There is a stack, and it
 *   is ours to fix.
 *
 * Decided here rather than in the page, because `instanceof` does not survive
 * `postMessage` (D67).
 */
export type ErrorKind = "refusal" | "failure";

export type WorkerResponse =
  | { type: "ready"; catalog: ShapeCatalogEntry[] }
  | {
      type: "result";
      requestId: number;
      volumeMm3: number;
      sizeMm: SizeMm;
      /** The part's outline on the bed, for the fit advice (D78). */
      footprint: Footprint;
      mesh: PartMesh;
      /** What a script declared and said. Absent for a design built from items. */
      declared?: DeclaredParam[];
      notes?: string[];
    }
  | { type: "stl"; filename: string; bytes: ArrayBuffer }
  /** The answer to `tryScript`. Never an error: not building is the answer. */
  | { type: "scriptTried"; requestId: number; ok: boolean; problem?: string }
  /** The answer to `meshScript`. No mesh means it did not build. */
  | { type: "scriptMeshed"; requestId: number; mesh?: PartMesh }
  | { type: "error"; kind: ErrorKind; message: string; stack?: string };

/**
 * Vite's tsconfig uses the DOM lib, which types the global `self` as a Window.
 * Narrowing it here is cheaper than adding the webworker lib, which collides
 * with DOM.
 */
const ctx = self as unknown as {
  postMessage(message: WorkerResponse, transfer?: ArrayBuffer[]): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
};

/** Errors lose their prototype crossing postMessage, so flatten to strings. */
function flatten(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    return { message: error.message, stack: error.stack };
  }
  return { message: String(error) };
}

/**
 * Report something that did not work.
 *
 * A refusal travels on its own, without the `context` prefix and without a
 * stack: its message is already written for the person reading it, and
 * "Could not build the design: The text is only spaces" says the same thing
 * twice, the second time more usefully. A failure keeps both.
 */
function fail(context: string, error: unknown): void {
  if (isRefusal(error)) {
    console.warn(`[kernel worker] refused: ${error.message}`);
    ctx.postMessage({ type: "error", kind: "refusal", message: error.message });
    return;
  }
  console.error(`[kernel worker] ${context}:`, error);
  const { message, stack } = flatten(error);
  ctx.postMessage({ type: "error", kind: "failure", message: `${context}: ${message}`, stack });
}

// Start loading the 23 MB WASM build immediately; the page is already showing
// "Loading kernel..." by the time this worker spins up.
//
// The fonts the Text shape needs load alongside it — they are small and
// independent, so there is nothing to gain by waiting. Both have to be in place
// before `ready` goes out, or the first build of a restored design containing
// text would race a font that is still arriving.
const kernelReady: Promise<void> = Promise.all([
  initOpenCascade({ locateFile: () => wasmUrl }).then((oc) => setOC(oc)),
  loadBundledFonts(),
  // The mesh kernel (D85). A fraction of OpenCascade's size, so it costs
  // nothing to load alongside it — and loading it lazily would mean the first
  // organic shape stalled on a download instead of building.
  loadManifold(),
]).then(() => undefined);

kernelReady.then(
  () => ctx.postMessage({ type: "ready", catalog: catalog() }),
  (error: unknown) => fail("Kernel failed to load", error),
);

ctx.onmessage = async (event) => {
  const request = event.data;
  try {
    await kernelReady;
    switch (request?.type) {
      case "build": {
        const { volumeMm3, sizeMm, footprint, mesh, declared, notes } = buildDesign(request.design);
        // Hand the mesh buffers over rather than cloning them; the worker has
        // no further use for them. The request id goes back out so the page can
        // drop results for edits the user has already typed past.
        ctx.postMessage(
          { type: "result", requestId: request.requestId, volumeMm3, sizeMm, footprint, mesh, declared, notes },
          meshBuffers(mesh),
        );
        break;
      }
      case "exportStl": {
        const { filename, bytes } = await designStl(request.design);
        ctx.postMessage({ type: "stl", filename, bytes }, [bytes]);
        break;
      }
      case "tryScript": {
        /*
         * A rehearsal. The shape is built — soundness checks and all, so this
         * is exactly what a real build would do — and then thrown away.
         *
         * A failure is not an error here: "it does not build, and this is why"
         * is the answer the caller asked for. So it is reported as a result,
         * and only something genuinely unexpected goes to the error channel.
         */
        try {
          buildScriptShape(request.source, {});
          ctx.postMessage({ type: "scriptTried", requestId: request.requestId, ok: true });
        } catch (error) {
          ctx.postMessage({
            type: "scriptTried",
            requestId: request.requestId,
            ok: false,
            problem: error instanceof Error ? error.message : String(error),
          });
        }
        break;
      }
      case "meshScript": {
        /*
         * As `tryScript`, but the mesh comes back. A script that does not build
         * answers with no mesh rather than an error: the caller is taking a
         * photograph, and "there was nothing to photograph" is an answer.
         */
        try {
          const { body } = buildScriptShape(request.source, {});
          const mesh = bodyDisplayMesh(body, toPartMesh);
          ctx.postMessage(
            { type: "scriptMeshed", requestId: request.requestId, mesh },
            meshBuffers(mesh),
          );
        } catch {
          ctx.postMessage({ type: "scriptMeshed", requestId: request.requestId });
        }
        break;
      }
      default:
        throw new Error(`Unknown request ${JSON.stringify(request)}`);
    }
  } catch (error) {
    fail(request?.type === "exportStl" ? "STL export failed" : "Could not build the design", error);
  }
};
