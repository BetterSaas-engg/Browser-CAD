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
import { exportDesign } from "./exportDesign";
import type { ExportFormat } from "./exportFormats";
import { checkPrintability } from "../print/printability";
import type { PrintReport } from "../print/printability";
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
  /**
   * Write this design out as a file.
   *
   * One request for all three formats rather than one per format: the build is
   * identical, only the last step differs, and a second message type would have
   * meant a second copy of the timeout, the button state and the download.
   */
  | { type: "export"; format: ExportFormat; design: Design }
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

/**
 * Which step this went wrong in.
 *
 * It decides what the page is allowed to conclude. A refusal while *building*
 * means there is no part — the status line says "Not built" and nothing can be
 * exported. A refusal while *exporting* means the part is fine and this one
 * format cannot carry it: the design on screen is still good, still measured,
 * and still exportable as something else. Conflating the two left the Export
 * button disabled after a blended part was offered as STEP, which looked like
 * the app had broken.
 */
export type ErrorStage = "build" | "export";

export type WorkerResponse =
  | { type: "ready"; catalog: ShapeCatalogEntry[] }
  | {
      type: "result";
      requestId: number;
      volumeMm3: number;
      sizeMm: SizeMm;
      /** The part's outline on the bed, for the fit advice (D78). */
      footprint: Footprint;
      /**
       * Whether the machine can make this, checked against the A1 (D94).
       *
       * Worked out here rather than in the page because it is arithmetic over
       * the triangles, and the worker is the only place that has them before
       * they are handed across. It travels with the result so the panel can
       * never be describing a part other than the one in the viewport.
       */
      printability: PrintReport;
      mesh: PartMesh;
      /** What a script declared and said. Absent for a design built from items. */
      declared?: DeclaredParam[];
      notes?: string[];
    }
  | { type: "exported"; filename: string; bytes: ArrayBuffer; mime: string }
  /** The answer to `tryScript`. Never an error: not building is the answer. */
  | { type: "scriptTried"; requestId: number; ok: boolean; problem?: string }
  /** The answer to `meshScript`. No mesh means it did not build. */
  | { type: "scriptMeshed"; requestId: number; mesh?: PartMesh }
  | { type: "error"; kind: ErrorKind; during: ErrorStage; message: string; stack?: string };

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
function fail(context: string, during: ErrorStage, error: unknown): void {
  if (isRefusal(error)) {
    console.warn(`[kernel worker] refused: ${error.message}`);
    ctx.postMessage({ type: "error", kind: "refusal", during, message: error.message });
    return;
  }
  console.error(`[kernel worker] ${context}:`, error);
  const { message, stack } = flatten(error);
  ctx.postMessage({
    type: "error",
    kind: "failure",
    during,
    message: `${context}: ${message}`,
    stack,
  });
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
  (error: unknown) => fail("Kernel failed to load", "build", error),
);

ctx.onmessage = async (event) => {
  const request = event.data;
  try {
    await kernelReady;
    switch (request?.type) {
      case "build": {
        const { volumeMm3, sizeMm, footprint, mesh, declared, notes } = buildDesign(request.design);
        const printability = checkPrintability({ mesh, sizeMm, volumeMm3, footprint });
        // Hand the mesh buffers over rather than cloning them; the worker has
        // no further use for them. The request id goes back out so the page can
        // drop results for edits the user has already typed past.
        ctx.postMessage(
          {
            type: "result",
            requestId: request.requestId,
            volumeMm3,
            sizeMm,
            footprint,
            printability,
            mesh,
            declared,
            notes,
          },
          meshBuffers(mesh),
        );
        break;
      }
      case "export": {
        const { filename, bytes, mime } = await exportDesign(request.design, request.format);
        ctx.postMessage({ type: "exported", filename, bytes, mime }, [bytes]);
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
    if (request?.type === "export") {
      fail(`The ${request.format.toUpperCase()} file could not be written`, "export", error);
    } else {
      fail("Could not build the design", "build", error);
    }
  }
};
