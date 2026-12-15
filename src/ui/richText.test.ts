/**
 * @vitest-environment happy-dom
 *
 * The note panel showed `**Height:** 90 mm` with the asterisks on screen. These
 * check it renders, and — the part that matters more — that it renders as
 * *elements* rather than as markup, because the text is a model's output.
 */
import { describe, expect, it } from "vitest";
import { renderNote, splitRuns } from "./richText";

const render = (note: string): HTMLElement => {
  const container = document.createElement("div");
  renderNote(container, note);
  return container;
};

describe("splitting a line", () => {
  it("finds bold and code spans", () => {
    expect(splitRuns("the **big** `box` here")).toEqual([
      { text: "the ", kind: "plain" },
      { text: "big", kind: "bold" },
      { text: " ", kind: "plain" },
      { text: "box", kind: "code" },
      { text: " here", kind: "plain" },
    ]);
  });

  it("leaves an unbalanced marker exactly as written", () => {
    // Half-rendering a line is worse than not rendering it. A stray `**` is
    // more readable than a `<strong>` that swallows the rest of the note.
    expect(splitRuns("a ** b")).toEqual([{ text: "a ** b", kind: "plain" }]);
    expect(splitRuns("2 * 3 * 4")).toEqual([{ text: "2 * 3 * 4", kind: "plain" }]);
  });

  it("handles a line that is only bold", () => {
    expect(splitRuns("**all of it**")).toEqual([{ text: "all of it", kind: "bold" }]);
  });

  it("leaves plain text alone", () => {
    expect(splitRuns("nothing special")).toEqual([{ text: "nothing special", kind: "plain" }]);
  });
});

describe("rendering a note", () => {
  it("renders bold as an element, not as asterisks", () => {
    const container = render("**Height:** 90 mm");
    expect(container.querySelector("strong")?.textContent).toBe("Height:");
    expect(container.textContent).toBe("Height: 90 mm");
    expect(container.textContent).not.toContain("*");
  });

  it("renders inline code", () => {
    expect(render("set `headSize` to 40").querySelector("code")?.textContent).toBe("headSize");
  });

  it("makes one list out of a run of bullets", () => {
    const container = render("I assumed:\n- 2 mm walls\n- a 4 mm hole\n* and a flat base");
    expect(container.querySelectorAll("ul")).toHaveLength(1);
    expect([...container.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "2 mm walls",
      "a 4 mm hole",
      "and a flat base",
    ]);
    expect(container.querySelector("p")?.textContent).toBe("I assumed:");
  });

  it("separates paragraphs on a blank line and joins wrapped ones", () => {
    const container = render("First thing\nwrapped onto two lines.\n\nSecond thing.");
    const paragraphs = [...container.querySelectorAll("p")].map((p) => p.textContent);
    expect(paragraphs).toEqual(["First thing wrapped onto two lines.", "Second thing."]);
  });

  it("empties the container first, so two notes do not stack", () => {
    const container = document.createElement("div");
    renderNote(container, "first");
    renderNote(container, "second");
    expect(container.textContent).toBe("second");
  });

  it("renders nothing at all for an empty note", () => {
    expect(render("   \n  ").childNodes).toHaveLength(0);
  });

  it("treats markup in the note as text, never as markup", () => {
    /*
     * The important one. The note is written by a model, and this is the one
     * place it reaches the DOM. A `<script>` in it must be four words on screen
     * and nothing else — which is what building nodes rather than assigning
     * innerHTML guarantees (D65's reasoning, applied here).
     */
    const container = render('**Note:** <script>alert("x")</script> & <b>bold</b>');
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain('<script>alert("x")</script>');
    expect(container.textContent).toContain("<b>bold</b>");
  });

  it("leaves constructs it does not handle exactly as written", () => {
    // Four constructs are handled on purpose. A heading is not one of them, and
    // showing the hash is more honest than dropping the line.
    expect(render("# A heading").textContent).toBe("# A heading");
  });
});
