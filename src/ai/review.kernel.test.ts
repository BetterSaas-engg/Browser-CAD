/**
 * The look-at-it round, with real geometry and real pictures.
 *
 * `ai.test.ts` drives the round with fake images and a fake endpoint, which
 * proves the decisions: keep the original when it looks right, take a revision
 * that builds, fall back when it does not. What it cannot prove is that the
 * pictures are pictures — that something was actually rendered, that it is a
 * valid PNG, and that it shows the part rather than an empty frame.
 *
 * That gap is exactly where the feature would fail silently. A renderer that
 * produced 320 squares of flat grey would still "work": the model would still
 * answer, and its answer would be about nothing. So this builds a real part,
 * rasterises it, and looks at the bytes.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import { loadManifoldFromDisk } from "../organic/loadManifold.node";
import { buildScriptShape, toPartMesh } from "../kernel/build";
import { bodyDisplayMesh } from "../organic/body";
import { rasterise } from "./rasterise.node";
import { generateDesign } from "./generateDesign";
import { LOOKS_RIGHT } from "./reviewSentinel";

beforeAll(async () => {
  setOC(await initOpenCascade());
  await loadManifoldFromDisk();
}, 180_000);

const DOG = readFileSync(
  fileURLToPath(new URL("../../samples/cartoon-dog.js", import.meta.url)),
  "utf8",
);

/** Render a script the way the review round does. */
function viewsOf(source: string) {
  const { body } = buildScriptShape(source, {});
  return rasterise(bodyDisplayMesh(body, toPartMesh));
}

describe("photographing a part", () => {
  /*
   * Built in `beforeAll`, not beside the describe.
   *
   * Vitest evaluates a describe body during collection, which happens before
   * any `beforeAll` has run — so a part built there is built without a kernel,
   * and the file fails to collect at all rather than failing a test.
   */
  let views: ReturnType<typeof viewsOf>;
  beforeAll(() => {
    views = viewsOf(DOG);
  }, 300_000);

  it("takes three views", () => {
    expect(views.map((view) => view.name)).toEqual(["front", "side", "three-quarter"]);
  });

  it("produces real PNGs", () => {
    for (const view of views) {
      const bytes = Buffer.from(view.base64, "base64");
      // The PNG signature, then the first chunk must be IHDR.
      expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
      expect(bytes.subarray(-8, -4).toString("ascii")).toBe("IEND");
      expect(bytes.readUInt32BE(16)).toBe(320);
      expect(bytes.readUInt32BE(20)).toBe(320);
    }
  });

  it("shows the part rather than an empty frame", () => {
    /*
     * The failure this file exists for. A renderer producing flat grey would
     * pass every other check here and make the whole round meaningless, so the
     * compressed size is used as a proxy for "there is something in it": an
     * empty 320-square frame deflates to a few hundred bytes, and a shaded
     * figure does not.
     */
    for (const view of views) {
      expect(Buffer.from(view.base64, "base64").length).toBeGreaterThan(4_000);
    }

    // And the three views differ from each other, which a camera that never
    // moved would not manage.
    expect(views[0].base64).not.toBe(views[1].base64);
    expect(views[1].base64).not.toBe(views[2].base64);
  });

  it("gives back nothing for a part with no triangles", () => {
    expect(
      rasterise({
        vertices: new Float32Array(),
        triangles: new Uint32Array(),
        normals: new Float32Array(),
        edges: new Float32Array(),
      }),
    ).toEqual([]);
  });
});

describe("the round, end to end, with real pictures", () => {
  /** An endpoint that answers the first call with a script and then approves. */
  function endpoint(replies: string[]) {
    const seen: { images?: { name: string; base64: string }[] }[] = [];
    let index = 0;
    const impl = (async (_url: unknown, init?: RequestInit) => {
      seen.push(JSON.parse(String(init?.body)));
      return {
        ok: true,
        status: 200,
        json: async () => ({ text: replies[index++] ?? LOOKS_RIGHT }),
      } as Response;
    }) as unknown as typeof fetch;
    return { impl, seen };
  }

  it("sends pictures of what was really built, and keeps a part it approves", async () => {
    const { impl, seen } = endpoint([`Here it is.\n\n\`\`\`js\n${DOG}\`\`\``, LOOKS_RIGHT]);

    const outcome = await generateDesign({
      description: "a cartoon dog about 90 mm tall",
      isDev: true,
      tryScript: async () => ({ ok: true }),
      renderViews: async (source) => viewsOf(source),
      fetchImpl: impl,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.review).toEqual({ verdict: "looks-right" });
    expect(outcome.design.script.source.trim()).toBe(DOG.trim());

    // The second call carried three real PNGs of the dog it had just built.
    const review = seen[1];
    expect(review.images).toHaveLength(3);
    for (const image of review.images ?? []) {
      expect(Buffer.from(image.base64, "base64").subarray(1, 4).toString("ascii")).toBe("PNG");
    }
  }, 300_000);
});
