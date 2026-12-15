/**
 * The small amount of Markdown a model writes, rendered as real elements.
 *
 * Claude's assumptions note comes back with `**Height:** 90 mm` and bullet
 * lists in it, because that is how a model writes prose. The panel showed it
 * with `textContent`, so the asterisks were on screen.
 *
 * Two things this is *not*:
 *
 *  - **It is not `innerHTML`.** The note is text the app did not write, and
 *    putting it in the DOM as markup would mean the one place a model's output
 *    becomes executable (D65 made the same call about the raw-reply panel).
 *    Every node here is made with `createElement` and filled with
 *    `textContent`, so a note full of angle brackets is text.
 *  - **It is not a Markdown parser.** Four constructs are handled — bold,
 *    inline code, bullet lists and paragraphs — because those are the four that
 *    turn up. Anything else is left exactly as written, which is the honest
 *    outcome for a renderer this small: a stray `#` reads as a `#` rather than
 *    silently vanishing.
 */

/** Split a line into runs of plain text, bold text and inline code. */
interface Run {
  text: string;
  kind: "plain" | "bold" | "code";
}

/**
 * Find `**bold**` and `` `code` `` spans.
 *
 * One pass, alternating between "outside a span" and "inside one". Unbalanced
 * markers — a `**` with no partner — fall through as plain text, which is what
 * anyone reading it would prefer to a half-rendered line.
 */
export function splitRuns(line: string): Run[] {
  const runs: Run[] = [];
  let plain = "";

  const flush = (): void => {
    if (plain !== "") runs.push({ text: plain, kind: "plain" });
    plain = "";
  };

  let i = 0;
  while (i < line.length) {
    const bold = line.startsWith("**", i) ? line.indexOf("**", i + 2) : -1;
    const code = line[i] === "`" ? line.indexOf("`", i + 1) : -1;

    if (bold > i + 1) {
      flush();
      runs.push({ text: line.slice(i + 2, bold), kind: "bold" });
      i = bold + 2;
      continue;
    }
    if (code > i) {
      flush();
      runs.push({ text: line.slice(i + 1, code), kind: "code" });
      i = code + 1;
      continue;
    }

    plain += line[i];
    i += 1;
  }

  flush();
  return runs;
}

/** One line's runs, as DOM nodes. */
function renderLine(line: string): Node[] {
  return splitRuns(line).map((run) => {
    if (run.kind === "plain") return document.createTextNode(run.text);
    const element = document.createElement(run.kind === "bold" ? "strong" : "code");
    element.textContent = run.text;
    return element;
  });
}

/** Is this line a bullet? `- `, `* ` and `• ` all count. */
const BULLET = /^\s*[-*•]\s+/;

/**
 * Render a note into an element, replacing whatever was there.
 *
 * Blank lines separate paragraphs; runs of bullets become one list. The
 * container is emptied first, so calling this twice does not stack two notes.
 */
export function renderNote(container: HTMLElement, note: string): void {
  container.replaceChildren();
  if (note.trim() === "") return;

  const lines = note.split(/\r?\n/);
  let paragraph: string[] = [];
  let list: HTMLUListElement | null = null;

  const endParagraph = (): void => {
    if (paragraph.length === 0) return;
    const p = document.createElement("p");
    p.append(...renderLine(paragraph.join(" ")));
    container.append(p);
    paragraph = [];
  };

  const endList = (): void => {
    list = null;
  };

  for (const line of lines) {
    if (line.trim() === "") {
      endParagraph();
      endList();
      continue;
    }

    if (BULLET.test(line)) {
      endParagraph();
      if (list === null) {
        list = document.createElement("ul");
        container.append(list);
      }
      const item = document.createElement("li");
      item.append(...renderLine(line.replace(BULLET, "")));
      list.append(item);
      continue;
    }

    endList();
    paragraph.push(line);
  }

  endParagraph();
}
