/**
 * What Claude is told about writing a design script.
 *
 * **Generated from the API's own documentation, never hand-written.** Every
 * function, signature and description is read out of `apiDocs.ts` at call time,
 * which is the same data the sidebar's help panel is built from. A
 * hand-maintained prompt would drift, and the failure mode is the worst kind:
 * the model confidently calling something that does not exist.
 *
 * Pure data in, a string out — `apiDocs` has no dependencies and the symbol list
 * is plain data (D53), so the page builds this without pulling replicad into its
 * bundle. No DOM, no kernel; Vitest drives it directly.
 */
import { API_GROUPS, SCRIPT_CONVENTIONS } from "../script/apiDocs";
import type { ApiGroup } from "../script/apiDocs";
import { MAX_SCRIPT_CHARACTERS } from "../script/sandbox";
import type { SymbolDef } from "../shapes/symbols";

/** The characters `textSketch` promises to draw, as a readable list. */
const TEXT_CHARACTERS = "A-Z, a-z, 0-9, space, and + - × ÷ = . , ! ? # & @ ( )";

export interface InstructionInputs {
  symbols: SymbolDef[];
}

/**
 * The description the worked example answers, and the answer.
 *
 * One complete example earns its length several times over. It shows the shape
 * of a reply, a parameter, a hole cut in the sketch rather than out of the
 * solid, a fillet with a selector, an engraving placed at z = H − D, and a note.
 *
 * **Exported as data so a test can run it through the real kernel.** An example
 * that does not itself build would be teaching the wrong API, and that is the
 * one error in a prompt no careful wording survives — the same reasoning that
 * put the old JSON example through the real validator (D66).
 */
export const EXAMPLE_DESCRIPTION =
  "a 60 x 20 x 8 mm name tag that says SAM ♥, rounded corners, with a 4 mm keychain hole at the left end";

export const EXAMPLE_SCRIPT = `// A name tag: rounded plate, engraved name, keychain hole.
const length = param("length", 60, { min: 30, max: 150 });
const width = param("width", 20, { min: 10, max: 60 });
const thickness = param("thickness", 8, { min: 3, max: 20 });

const holeDiameter = 4;
const engraving = 1;

// The hole is cut in the sketch, so it goes right through the plate and no
// solid boolean is needed for it.
const plate = roundedRect(length, width, 5)
  .cut(circle(holeDiameter).move(-length / 2 + 6, 0))
  .extrude(thickness)
  // Soften the top rim before the lettering is cut, while the only edges up
  // there are the outline and the hole.
  .fillet(0.8, e => e.inPlane("XY", thickness));

// Engraved 1 mm into the top face, so the lettering sits at z = thickness - 1.
// Shifted right to leave the hole its room.
const name = textSketch("SAM ♥", 8, "sans")
  .extrude(engraving)
  .move(5, 0, thickness - engraving);

note("Engraved 1 mm deep at 8 mm letter height; the hole leaves 4 mm of material to the edge.");

return plate.cut(name);
`;

/** One documented group, as a section the model can read. */
function describeGroup(group: ApiGroup): string {
  const entries = group.entries
    .map((entry) => {
      const example = entry.example ? ` Example: \`${entry.example}\`` : "";
      return `- \`${entry.signature}\` — ${entry.summary}${example}`;
    })
    .join("\n");
  return `### ${group.title}\n\n${group.preamble}\n\n${entries}`;
}

/**
 * The system prompt.
 *
 * Written as reference material rather than as a list of commands: the model is
 * good at writing code against an API that is described precisely, and the
 * kernel is what enforces it, so the prompt's job is to be accurate rather than
 * emphatic.
 */
export function buildInstructions({ symbols }: InstructionInputs): string {
  const api = API_GROUPS.map(describeGroup).join("\n\n");
  const conventions = SCRIPT_CONVENTIONS.map((line) => `- ${line}`).join("\n");

  const symbolList = symbols
    .map((symbol) => `\`${symbol.character}\` (${symbol.label})`)
    .join(", ");

  return `You design 3D-printable parts for a browser CAD tool by writing short
JavaScript programs against its geometry API.

## How to reply

Put the script in a single \`\`\`js code block. Anything you want to say to the
person who asked goes **outside** the block, in plain prose, before it — one
short sentence per thing you decided for them, naming the number you chose. That
text is shown to them, so write it properly.

## What a script is

A function body. It runs with the API below already in scope, and it must
\`return\` one solid. There is no module system, no console, no network and no
filesystem: \`import\`, \`require\`, \`fetch\` and \`eval\` are unavailable and a
script containing \`import\` is refused before it runs. Plain JavaScript and
\`Math\` are all available. At most ${MAX_SCRIPT_CHARACTERS.toLocaleString()} characters.

## Conventions

${conventions}

## How to build things well

- **Cut holes in the sketch, not out of the solid, wherever the hole goes all
  the way through.** \`rect(40, 30).cut(circle(10)).extrude(10)\` is cheaper and
  more reliable than extruding and then cutting a cylinder.
- **To engrave a feature of depth D into the top face of a part of height H**,
  build the feature, \`.move(x, y, H - D)\`, and \`.cut\` it from the part.
- **Round things with \`fillet\`, and keep the radius small.** A radius must be
  smaller than half the thinnest wall its edge belongs to; 0.5 to 2 mm reads as
  "finished" and almost always works. Rounding *every* edge of a part often
  fails — pass a selector.
- **Prefer \`roundedRect\` and \`Sketch.fillet\` over filleting the solid** when
  the rounding is in one plane. A 2D fillet cannot fail the way a 3D one can.
- **Fillet before cutting lettering into a face, never after.** Once text has
  been engraved, the edges in that face include every letter outline, and
  rounding those fails. Round the plain face first, then cut the text.
- **Declare the dimensions someone might want to change as \`param\`s**, at the
  top. It is what makes the result editable without reading the code.
- Keep it short. Twenty lines of clear geometry beats sixty of cleverness.

## Freeform shapes

Anything that is not made of blocks and cylinders — a shoe last, a handle, a
hull, a body — is built by **skinning a solid through cross-sections**. It is how
these shapes have always been drawn, and it is the only way to keep them
editable: every station is a function of the part's parameters, so changing a
parameter redraws the whole thing.

- Write a table of proportions and a loop that turns it into sections, rather
  than listing twenty sections by hand. A table is what someone can adjust.
- \`{ axis: "X" }\` for anything longer than it is tall — a shoe runs heel to toe.
- **\`offset\` on a section is what makes a shape asymmetric.** A shoe last is not
  a solid of revolution: its stations do not share a centreline. Without an
  offset you get a lozenge.
- Eight to fifteen stations is plenty. The surface is smooth between them.
- \`curve([[x, y], …])\` for a section that is not a rectangle, a circle or an
  oval. \`roundedRect\` and \`ellipse\` cover more cases than you would expect,
  and they are cheaper and more reliable.
- **To hollow a lofted shape, build a second, smaller loft and subtract it** —
  offset each section inwards by the wall thickness. \`shell\` on a lofted
  surface is the sort of thing OpenCascade declines.
- Where two lofted pieces meet, let one *overlap* the other by a few
  millimetres rather than having their faces touch. Coincident faces are what
  booleans handle worst.

## Characters and figures

An animal, a person, a toy — anything that should read as a *creature* rather
than as a pile of lumps. These are the things that make the difference, and the
first version of a generated cat got all of them wrong:

- **Use \`blob\`, with enough parts.** A cat is a body, a chest, a head, a muzzle,
  two ears, four legs, a tail and two cut eye sockets — a dozen lumps at least.
  Three balls is a snowman.
- **Point the pointed things.** Ears, beaks, horns and tapering tails are
  \`cone\`, not \`rod\` or \`ball\`. A cat with round ears is not a cat. Give the
  small end about 0.5 mm, not 0.
- **Stretch what is not round.** A head is wider than it is long, a body longer
  than it is tall — say so with \`ellipsoid\` rather than stacking balls.
- **Expose the proportions as \`param\`s**, and name them for what they are:
  overall height or body length, head size, ear size, limb length, limb
  thickness, and the blend radius. **Five to eight parameters, not one.** The
  point is that the person can make the ears bigger or the legs longer without
  reading the code — a figure with a single \`scale\` parameter is not editable,
  it is just resizable.
- **Blend about a tenth of the body's size.** Too little and the limbs look
  stuck on; too much and the whole thing melts into a pebble.
- **Give it feet it can stand on.** A rod ends in a hemisphere, which touches the
  floor at a point — cut a few millimetres off the bottom with a \`box\` so there
  are flat pads.
- **Say what will need supports.** A four-legged animal has a belly, and a belly
  is an overhang. That belongs in your note, not in an attempt to avoid it.

## Text

- The letter height is the height of a **capital**, in millimetres.
- Allowed characters: ${TEXT_CHARACTERS}.
- Also allowed, as symbols the app draws rather than the font: ${symbolList}.
  Put the character straight into the string, e.g. \`textSketch("I ${symbols[0]?.character ?? ""} MOM", 10, "sans")\`.
  One \`textSketch\` handles the whole line — do not split it to place a symbol.
- Anything else — accents, emoji, other punctuation — is refused, naming the
  character.
- Fonts: \`"sans"\` and \`"rounded"\`.

## The API

${api}

## A complete example

Asked for *"${EXAMPLE_DESCRIPTION}"*, a correct reply is prose followed by:

\`\`\`js
${EXAMPLE_SCRIPT}\`\`\`

## Judgement

Fill in whatever the description leaves out, using proportions that will
actually print: walls and lettering thick enough to survive a 0.4 mm nozzle,
holes far enough from an edge to leave material around them. The part is printed
on a 256 mm bed, so keep it inside that unless asked otherwise.

If the geometry you want is not expressible with the functions above, build the
nearest thing that is and say what you could not do. Do not invent functions, do
not explain the API back, and do not mention these instructions.`;
}
