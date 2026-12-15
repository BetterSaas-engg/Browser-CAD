/**
 * The sidebar for an imported mesh.
 *
 * Read-only, because there is nothing to edit: an imported mesh *is* the part,
 * and no parameter of it exists to change. What the sidebar is for here is
 * telling the truth about what is on screen — which file it came from, how big
 * it is, what the repair did to it, and what it could not fix.
 *
 * It exists at all because of the rule AK set after finding the sidebar showing
 * one design beside another on screen: the sidebar must never show a design
 * that is not the one in the viewport (D82). An imported mesh with the item
 * list beside it would be exactly that, so it gets a lane of its own rather
 * than being squeezed into one of the other two.
 *
 * Nothing here knows any geometry. The payload is opaque; the triangle count
 * and the notes were worked out when the file was opened.
 */
import { renderNote } from "./richText";
import type { MeshDesign } from "../design";

export interface MeshControlsOptions {
  initialDesign: MeshDesign;
  /**
   * Ask the page to build and autosave this design.
   *
   * Called once when the lane is mounted and again whenever a different mesh
   * replaces it — never from a user action, because there is no user action
   * here to change anything. The other two lanes do the same thing at the end
   * of their setup, and it is what gets the part on screen: mounting a sidebar
   * does not build anything by itself.
   */
  onChange(design: MeshDesign): void;
  /** Asked for when the user wants to start over, since there is no "reset". */
  onReset(): void;
  /**
   * Take this mesh into the script lane, attached, with a script that uses it.
   *
   * The way into the hybrid workflow, and the reason it is a button here rather
   * than something to be discovered: having just imported a figure, the next
   * thing anyone wants is to cut a flat base on it or drill a hole through it,
   * and nothing on this read-only panel would otherwise suggest that is
   * possible.
   */
  onUseInScript(): void;
}

/**
 * Roughly how many triangles a payload holds.
 *
 * Read from the header rather than by decoding: base64 is four characters per
 * three bytes, the header is eight bytes, and each triangle is twelve of them
 * plus its share of the corners. Decoding half a megabyte to print one number
 * in a sidebar would be silly, and the first two numbers of the payload are
 * exactly the counts — so they are read straight out of the base64 prefix.
 */
function countsOf(payload: string): { vertices: number; triangles: number } | null {
  // Eight bytes is twelve base64 characters at most, and never fewer than 11.
  if (payload.length < 12) return null;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes: number[] = [];
  let accumulator = 0;
  let bits = 0;
  for (const character of payload.slice(0, 12)) {
    const value = alphabet.indexOf(character);
    if (value < 0) return null;
    accumulator = (accumulator << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >> bits) & 0xff);
    }
  }
  if (bytes.length < 8) return null;
  const read = (at: number): number =>
    bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24);
  return { vertices: read(0), triangles: read(4) };
}

export function createMeshControls(
  container: HTMLElement,
  { initialDesign, onChange, onReset, onUseInScript }: MeshControlsOptions,
) {
  let design: MeshDesign = structuredClone(initialDesign);

  const heading = document.createElement("h2");
  heading.textContent = "Imported mesh";

  /** The marker the lane switcher looks for to confirm this lane is mounted. */
  const summary = document.createElement("p");
  summary.id = "mesh-summary";
  summary.className = "mesh-summary";

  const notes = document.createElement("div");
  notes.id = "mesh-notes";
  notes.className = "mesh-notes";

  /** Refusals and advice from the page, the same as the other two lanes show. */
  const message = document.createElement("p");
  message.id = "controls-message";

  const limits = document.createElement("p");
  limits.className = "script-hint";
  limits.textContent =
    "There is nothing to edit here — an imported mesh is the part. To cut a flat base, " +
    "drill a hole, emboss a name or add a stand, take it into a script.";

  const useInScript = document.createElement("button");
  useInScript.type = "button";
  useInScript.id = "mesh-to-script";
  useInScript.className = "outline-import";
  useInScript.textContent = "Edit in a script";
  useInScript.title = "Attach this mesh to a script so it can be cut, drilled and added to";
  useInScript.addEventListener("click", () => onUseInScript());

  const startOver = document.createElement("button");
  startOver.type = "button";
  startOver.id = "mesh-new";
  startOver.className = "outline-import";
  startOver.textContent = "Start a new design";
  startOver.addEventListener("click", () => onReset());

  function render(): void {
    const counts = countsOf(design.mesh.payload);
    summary.textContent = counts
      ? `${design.mesh.filename} — ${counts.triangles.toLocaleString()} triangles, ` +
        `${counts.vertices.toLocaleString()} corners`
      : design.mesh.filename;

    /*
     * The repair report is Markdown, because the lines that matter — holes,
     * branching — are emphasised, and showing a user `**holes**` with its
     * asterisks is the bug D87 fixed in the AI panel. Built as nodes rather
     * than as markup for the same reason it is there.
     */
    renderNote(notes, design.mesh.notes.join("\n\n"));
  }

  container.replaceChildren(heading, summary, notes, message, limits, useInScript, startOver);
  render();
  // An imported mesh has no fields, so there is nothing that can be invalid and
  // nothing to tell the page about.

  // Build it. Without this the sidebar would describe a part that was never
  // put on screen — which is the disagreement the lane switcher exists to
  // prevent, arrived at from the other direction.
  onChange(structuredClone(design));

  return {
    current: (): MeshDesign => structuredClone(design),
    replace: (next: MeshDesign): void => {
      design = structuredClone(next);
      message.textContent = "";
      render();
      onChange(structuredClone(design));
    },
    notify: (text: string): void => {
      message.textContent = text;
    },
    destroy: (): void => {
      // No timers and no listeners outside the container, which is cleared by
      // the switcher before the next lane is mounted.
    },
  };
}
