/**
 * 3MF export.
 *
 * Why this and not just STL: an STL file says nothing about units. Every slicer
 * assumes millimetres and is right by convention, but the convention is all
 * there is — a file is a list of triangles and nothing else. 3MF declares its
 * unit, carries one indexed vertex list instead of repeating every corner three
 * times, and is what Bambu Studio uses as its own project format.
 *
 * The scope here is one solid part, which is what this app makes. 3MF can carry
 * colours, materials, several objects, build plates and slicer settings; none of
 * that exists upstream of this function, so none of it is written. A reader is
 * required to ignore what it does not understand, not to invent what is absent.
 *
 * Structure of the package (OPC, the same container Office files use):
 *
 *   [Content_Types].xml   what each extension means
 *   _rels/.rels           the root relationship, pointing at the model
 *   3D/3dmodel.model      the mesh
 */
import type { PartMesh } from "../mesh";
import { writeZip } from "./zip";

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>
`;

const RELATIONSHIPS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rel0" Target="/3D/3dmodel.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
`;

/**
 * How many decimals a coordinate gets.
 *
 * Six: a micron is already two orders of magnitude finer than anything a 0.4 mm
 * nozzle can place, and the mesh arrives as Float32 anyway, which carries about
 * seven significant digits. More decimals would be transcribing float noise and
 * paying for it in file size — on a 200,000-triangle part each extra digit is
 * most of a megabyte before compression.
 */
const DECIMALS = 6;

/**
 * Format a coordinate without an exponent.
 *
 * `toFixed` then strips the trailing zeros, because "20" and "20.000000" are the
 * same number and one of them is six bytes longer on every vertex. The exponent
 * matters: XML schema's `double` permits `1e-7`, but 3MF readers in the wild
 * have been known to mis-parse it, and a part placed at 1e-7 mm instead of
 * 0.0000001 mm is the kind of bug nobody finds for months.
 */
function coordinate(value: number): string {
  // -0 formats as "-0", which is valid but reads as a mistake.
  if (Object.is(value, -0)) return "0";
  const fixed = value.toFixed(DECIMALS);
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
}

/**
 * The model part of a 3MF package.
 *
 * Exported separately so a test can read the XML without unzipping anything.
 */
export function modelXml(mesh: PartMesh): string {
  const vertices: string[] = [];
  for (let v = 0; v + 2 < mesh.vertices.length; v += 3) {
    vertices.push(
      `   <vertex x="${coordinate(mesh.vertices[v])}" y="${coordinate(
        mesh.vertices[v + 1],
      )}" z="${coordinate(mesh.vertices[v + 2])}"/>`,
    );
  }

  const triangles: string[] = [];
  for (let t = 0; t + 2 < mesh.triangles.length; t += 3) {
    /*
     * Winding is passed through untouched, and that is a decision.
     *
     * 3MF requires the right-hand rule: looking at a triangle from outside the
     * solid, its corners run counter-clockwise. Both kernels already produce
     * that — OpenCascade's tessellation respects face orientation, and Manifold
     * refuses to produce anything non-manifold at all. Re-deriving the winding
     * here from a computed normal would be guessing at what is already known,
     * and would get thin walls wrong where the "outside" is a matter of which
     * side you came from.
     */
    triangles.push(
      `   <triangle v1="${mesh.triangles[t]}" v2="${mesh.triangles[t + 1]}" v3="${
        mesh.triangles[t + 2]
      }"/>`,
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <metadata name="Application">browser-cad</metadata>
 <resources>
  <object id="1" type="model">
   <mesh>
    <vertices>
${vertices.join("\n")}
    </vertices>
    <triangles>
${triangles.join("\n")}
    </triangles>
   </mesh>
  </object>
 </resources>
 <build>
  <item objectid="1"/>
 </build>
</model>
`;
}

/** A mesh as a 3MF package. */
export async function threeMf(mesh: PartMesh): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();
  return writeZip([
    /*
     * `[Content_Types].xml` first, which is not merely conventional: the OPC
     * specification requires it to be the first part in the package, and some
     * readers take it literally rather than consulting the central directory.
     */
    { path: "[Content_Types].xml", data: encoder.encode(CONTENT_TYPES) },
    { path: "_rels/.rels", data: encoder.encode(RELATIONSHIPS) },
    { path: "3D/3dmodel.model", data: encoder.encode(modelXml(mesh)) },
  ]);
}
