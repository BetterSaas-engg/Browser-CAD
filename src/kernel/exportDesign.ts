/**
 * Turning a design into a file, in whichever format was asked for.
 *
 * Three formats, because they answer three different questions:
 *
 *   - **STL** — "print this." Triangles and nothing else. Universal, and the
 *     only one every slicer, printer and website has always read.
 *   - **3MF** — "print this, and be sure about the units." Indexed vertices, a
 *     declared millimetre unit, and Bambu Studio's own project container.
 *   - **STEP** — "open this in CAD." Real surfaces rather than triangles, so a
 *     cylinder stays a cylinder and someone else's CAD can fillet it.
 *
 * Geometry only: no worker, no DOM, so Vitest can check the bytes in Node.
 */
import type { Shape3D } from "replicad";
import type { Design } from "../design";
import type { PartMesh } from "../mesh";
import { buildDesignShape } from "./build";
import { STL_EXPORT_OPTIONS, binaryStl } from "./stl";
import { threeMf } from "./threeMf";
import { manifoldToPartMesh } from "../organic/meshing";
import type { Body } from "../organic/body";
import { refuse } from "../refusal";
import type { ExportFormat } from "./exportFormats";

export interface DesignExport {
  filename: string;
  bytes: ArrayBuffer;
  /** For the Blob the page hands to the browser's downloader. */
  mime: string;
}

/**
 * MIME types, such as they are.
 *
 * `model/stl` and `model/3mf` are registered with IANA; STEP's registration is
 * `model/step`, though plenty of tools still send `application/step`. None of
 * this affects the bytes — it decides what the browser calls the download, and
 * nothing more.
 */
const MIME: Record<ExportFormat, string> = {
  stl: "model/stl",
  "3mf": "model/3mf",
  step: "model/step",
};

/**
 * Tessellate an exact solid for export, five times finer than for display.
 *
 * The display mesh only has to look round; these bytes are the part (D17). The
 * normals come back with it because `mesh()` produces them anyway, and the edge
 * buffer is left empty — no export format carries a wireframe.
 */
function exportMeshOf(shape: Shape3D): PartMesh {
  const { vertices, triangles, normals } = shape.mesh(STL_EXPORT_OPTIONS);
  return {
    vertices: new Float32Array(vertices),
    triangles: new Uint32Array(triangles),
    normals: new Float32Array(normals),
    edges: new Float32Array(),
  };
}

/**
 * The triangles to write out, from either kernel.
 *
 * A mesh body already *is* triangles — it was meshed when it was built, at a
 * detail chosen then — so there is nothing to tessellate and re-meshing it
 * could only lose material.
 */
function trianglesOf(body: Body): PartMesh {
  return body.kind === "exact" ? exportMeshOf(body.shape) : manifoldToPartMesh(body.manifold);
}

/**
 * A design as a file.
 *
 * Flat-named — `design.stl`, `design.3mf`, `design.step`. A combined part has no
 * single key dimension to name it after the way one primitive does.
 */
export async function exportDesign(design: Design, format: ExportFormat): Promise<DesignExport> {
  const body = buildDesignShape(design);
  const filename = `design.${format}`;
  const mime = MIME[format];

  switch (format) {
    case "stl": {
      if (body.kind === "exact") {
        const blob = body.shape.blobSTL(STL_EXPORT_OPTIONS);
        return { filename, bytes: await blob.arrayBuffer(), mime };
      }
      return { filename, bytes: binaryStl(manifoldToPartMesh(body.manifold)), mime };
    }

    case "3mf":
      return { filename, bytes: await threeMf(trianglesOf(body)), mime };

    case "step": {
      /*
       * STEP is a boundary representation: exact surfaces, trimmed and sewn
       * together. A blended body has none — it is thirty thousand triangles,
       * and there is no cylinder in it to write down.
       *
       * It *could* be written as a faceted B-rep, one planar face per triangle.
       * That is a real STEP file and a useless one: it opens as an
       * unmodifiable thirty-thousand-face shell that no CAD package can fillet,
       * which is the only reason anyone wanted STEP in the first place. So this
       * refuses and says what to use instead, rather than producing something
       * technically valid that wastes the user's afternoon.
       */
      if (body.kind === "mesh") {
        refuse(
          "STEP cannot describe a blended shape. STEP stores exact surfaces, and a blended " +
            "part is a mesh — there is no cylinder or plane in it to write down. Export it " +
            "as 3MF or STL for printing, or rebuild the part from box, cylinder, loft and " +
            "the other exact shapes if you need it in CAD.",
        );
      }
      const blob = body.shape.blobSTEP();
      return { filename, bytes: await blob.arrayBuffer(), mime };
    }
  }
}
