/**
 * Photographs of the part, so Claude can look at what it made.
 *
 * A generated cat read as a blob, and nothing in the loop could have known: the
 * script built, the solid was sound, every check passed. The thing that was
 * wrong was *how it looked*, and the only way to ask that question is to render
 * it and look (D88).
 *
 * Three views, because one is not enough to tell a cat from a pebble: from the
 * front, from the side, and from three-quarters above, which is how anyone
 * actually looks at a figure.
 *
 * Rendered in the page rather than the worker. three.js and a WebGL context are
 * already here, and the page already has the mesh — the worker would need its
 * own renderer and its own canvas for no gain.
 */
import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  Scene,
  WebGLRenderer,
} from "three";
import type { PartMesh } from "../mesh";

/**
 * How big each image is.
 *
 * 320 square costs about 140 tokens an image, so three views is roughly 420 —
 * against the 2,600 the instructions already spend. Bigger buys nothing: the
 * question is "does this read as a cat", not "is this chamfer 0.4 mm".
 */
const SIZE = 320;

/** Where each camera sits, as a direction to look from. Z is up. */
const VIEWS: { name: string; from: [number, number, number] }[] = [
  { name: "front", from: [1, 0, 0] },
  { name: "side", from: [0, -1, 0] },
  { name: "three-quarter", from: [0.85, -0.85, 0.6] },
];

export interface Snapshot {
  name: string;
  /** A PNG, base64, with no data-URL prefix — what the API wants. */
  base64: string;
}

/**
 * Render a part from a few angles.
 *
 * Each call makes its own renderer and disposes of it. That is slower than
 * keeping one around, and it is deliberate: this runs once per generation, not
 * per frame, and a stray WebGL context held open for a feature used every few
 * minutes is the kind of thing that eventually breaks the viewport.
 */
export function renderViews(mesh: PartMesh): Snapshot[] {
  if (mesh.triangles.length === 0) return [];

  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  } catch {
    // No WebGL here for some reason. The caller carries on without pictures
    // rather than failing the generation, which would be a worse trade.
    return [];
  }

  try {
    renderer.setSize(SIZE, SIZE, false);
    renderer.setClearColor(0xf2f2f2, 1);

    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(mesh.vertices, 3));
    geometry.setAttribute("normal", new BufferAttribute(mesh.normals, 3));
    geometry.setIndex(new BufferAttribute(mesh.triangles, 1));
    geometry.computeBoundingSphere();
    const bounds = geometry.boundingSphere;
    if (!bounds) return [];

    const scene = new Scene();
    /*
     * A plain grey clay material, lit from one side.
     *
     * No colour, no texture, no grid, no axes: the question is about the shape,
     * and anything else in the frame is something for the model to comment on
     * instead. Matte grey with a single key light is how a sculptor photographs
     * a maquette, for the same reason.
     */
    const part = new Mesh(
      geometry,
      new MeshStandardMaterial({ color: 0xb8bcc2, roughness: 0.85, metalness: 0 }),
    );
    scene.add(part);
    scene.add(new AmbientLight(0xffffff, 1.5));
    const key = new DirectionalLight(0xffffff, 2.2);
    key.position.set(1, -1.4, 2);
    scene.add(key);

    const radius = bounds.radius * 1.12;
    const camera = new OrthographicCamera(-radius, radius, radius, -radius, 0.1, bounds.radius * 12);
    camera.up.set(0, 0, 1);

    const snapshots: Snapshot[] = [];
    for (const view of VIEWS) {
      const distance = bounds.radius * 4;
      camera.position.set(
        bounds.center.x + view.from[0] * distance,
        bounds.center.y + view.from[1] * distance,
        bounds.center.z + view.from[2] * distance,
      );
      camera.lookAt(bounds.center);
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);

      // `toDataURL` gives "data:image/png;base64,…"; the API wants the part
      // after the comma.
      const url = canvas.toDataURL("image/png");
      const comma = url.indexOf(",");
      if (comma > 0) snapshots.push({ name: view.name, base64: url.slice(comma + 1) });
    }

    geometry.dispose();
    part.material.dispose();
    return snapshots;
  } finally {
    renderer.dispose();
  }
}
