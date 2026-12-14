/**
 * Turning a design built from items into the script that builds the same part.
 *
 * The point is not conversion for its own sake. It is that the script lane
 * starts from a blank page, and a blank page is a bad place to learn an API
 * from — whereas "here is the thing you already made, as code" is a good one.
 * It is also the honest migration path: the item lane cannot do fillets, and
 * this is how an existing design gets to where it can.
 *
 * Pure text in, pure text out — no replicad, so the page can offer the button
 * without pulling the kernel in (D19).
 *
 * The one shape it cannot convert is Outline: its parameter is path data, and
 * there is no function in the script API that takes any. Rather than emit
 * something that nearly works, the conversion is refused and says why.
 */
import type { DesignItem, ItemDesign } from "../design";
import type { ParamValues } from "../shapes/shapeLibrary";

export type Conversion = { ok: true; source: string } | { ok: false; problem: string };

/** Trim float noise, so 20 reads as "20" and 1/3 does not run to the horizon. */
function n(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "0";
  return String(Number(value.toFixed(4)));
}

/** A string as a JavaScript literal, quotes and all. */
const quote = (value: unknown): string => JSON.stringify(String(value));

/**
 * How each library shape is written as script.
 *
 * A lookup rather than something derived from the catalogue: the catalogue
 * describes parameters, not how to write a call, and the two libraries are
 * deliberately not the same shape. `fromItems.test.ts` asserts that every shape
 * in the library appears here, so adding one to the library and forgetting this
 * is a failing test rather than a surprise.
 */
const AS_SCRIPT: Record<string, (p: ParamValues) => string | null> = {
  box: (p) => `box(${n(p.width)}, ${n(p.depth)}, ${n(p.height)})`,
  cylinder: (p) => `cylinder(${n(p.diameter)}, ${n(p.height)})`,
  sphere: (p) => `sphere(${n(p.diameter)})`,
  cone: (p) => `cone(${n(p.bottomDiameter)}, ${n(p.topDiameter)}, ${n(p.height)})`,

  // The library measures a triangular prism by its side length; `polygon` takes
  // the distance across the flats, which for an equilateral triangle is twice
  // the apothem — side / sqrt(3).
  "triangular-prism": (p) =>
    `polygon(3, ${n((p.side as number) / Math.sqrt(3))}).extrude(${n(p.height)})` +
    `  // equilateral, ${n(p.side)} mm side`,

  "hexagonal-prism": (p) => `polygon(6, ${n(p.acrossFlats)}).extrude(${n(p.height)})`,

  // Cut in the sketch and then extruded, which is what the library does and
  // what the script API recommends: cheaper and more reliable than cutting a
  // solid when the hole goes all the way through.
  "plate-with-hole": (p) =>
    `rect(${n(p.width)}, ${n(p.depth)}).cut(circle(${n(p.holeDiameter)})).extrude(${n(p.height)})`,

  text: (p) =>
    `textSketch(${quote(p.text)}, ${n(p.letterHeight)}, ${quote(p.font)}).extrude(${n(p.depth)})`,

  // Path data has no home in the script API. Refused rather than approximated.
  outline: () => null,
};

/** The shape ids this can convert. */
export const CONVERTIBLE_SHAPES = Object.keys(AS_SCRIPT);

/** One item as an expression, placement and all. */
function itemExpression(item: DesignItem): string | null {
  const write = AS_SCRIPT[item.shapeId];
  if (!write) return null;
  const base = write(item.params);
  if (base === null) return null;

  // Rotate first, then move — the same order `placeItem` applies them in, so
  // the position means "where the shape's own origin ends up" either way.
  const turned = item.rotationZ ? `${base}\n    .rotate(${n(item.rotationZ)})` : base;
  const { x, y, z } = item.position;
  if (!x && !y && !z) return turned;
  return `${turned}\n    .move(${n(x)}, ${n(y)}${z ? `, ${n(z)}` : ""})`;
}

/** Write a design of items as the script that builds the same part. */
export function scriptFromItems(design: ItemDesign): Conversion {
  if (design.items.length === 0) {
    return { ok: false, problem: "There is nothing to convert — the design has no items." };
  }

  const unconvertible = design.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => itemExpression(item) === null);

  if (unconvertible.length > 0) {
    const which = unconvertible.map(({ item, index }) => `item ${index + 1} (${item.shapeId})`);
    return {
      ok: false,
      problem:
        `A script cannot yet describe ${which.join(", ")}. An imported outline is stored as ` +
        "path data, and there is no script function that takes any — so converting this " +
        "design would quietly lose it.",
    };
  }

  const lines = ["// Converted from the shapes in the sidebar. Edit freely.", ""];

  design.items.forEach((item, index) => {
    const expression = itemExpression(item) as string;
    if (index === 0) {
      lines.push(`let part = ${expression};`);
      return;
    }
    lines.push("", `part = part.${item.operation === "cut" ? "cut" : "add"}(`);
    lines.push(`  ${expression},`);
    lines.push(");");
  });

  lines.push("", "return part;", "");
  return { ok: true, source: lines.join("\n") };
}
