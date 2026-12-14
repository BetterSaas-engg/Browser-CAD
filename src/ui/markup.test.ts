/**
 * Does the page contain the elements the app looks for?
 *
 * This test exists because of a real failure. Mid-way through building the
 * script lane, `main.ts` started asking for `#lane-shapes` before `index.html`
 * had it. `requireElement` threw at module load, which meant the status line
 * never moved past the "Starting…" that is baked into the markup, and the app
 * sat there with an empty sidebar and an empty viewport saying nothing. The
 * type-checker cannot see it — a selector is a string — and no other test
 * touched the DOM, so a green suite and a dead page went together.
 *
 * Deliberately not a DOM test. jsdom or happy-dom would be a dependency and a
 * second implementation of a browser to be subtly wrong about (the reasoning of
 * D43), and it is not needed: both sides are text, the question is whether one
 * mentions what the other asks for, and string matching answers it exactly.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const MARKUP = read("../../index.html");
const MAIN = read("../main.ts");

/** Every `#id` selector the page asks `requireElement` for. */
function requiredIds(source: string): string[] {
  return [...source.matchAll(/requireElement\(\s*"#([a-zA-Z][\w-]*)"/g)].map((match) => match[1]);
}

/** Every `id="…"` the markup defines. */
function definedIds(markup: string): Set<string> {
  return new Set([...markup.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
}

describe("the page has what the app asks of it", () => {
  const required = requiredIds(MAIN);
  const defined = definedIds(MARKUP);

  it("finds the lookups to check, so this test cannot pass by finding none", () => {
    // A regex that silently stopped matching would make everything below vacuous.
    expect(required.length).toBeGreaterThan(10);
    expect(required).toContain("status");
    expect(required).toContain("lane-script");
  });

  it.each(required.map((id) => [id]))("defines #%s", (id) => {
    expect(defined.has(id), `index.html has no element with id="${id}"`).toBe(true);
  });
});

describe("the page's own watchdog", () => {
  it("runs as a classic script, so it cannot fail the way a module can", () => {
    /*
     * The whole point of it. A `type="module"` script shares the fate of the
     * import graph it belongs to: when a module 504s, nothing in that graph
     * runs, including anything meant to report the failure. The watchdog has to
     * be outside that, which means a plain script tag.
     */
    // A bare `<script>` with no attributes at all is the proof: this pattern
    // cannot match a `type="module"` tag.
    const watchdog = /<script>([\s\S]*?)<\/script>/.exec(MARKUP);
    expect(watchdog, "index.html should carry an inline classic script").not.toBeNull();
    expect(watchdog?.[1]).toContain("__browserCadAlive");
    // And it does the three things it is for: a timeout, a rejected import, and
    // a script that will not load.
    expect(watchdog?.[1]).toContain("setTimeout");
    expect(watchdog?.[1]).toContain("unhandledrejection");
    expect(watchdog?.[1]).toMatch(/addEventListener\(\s*\n?\s*"error"/);
  });

  it("is armed before the app's own script is loaded", () => {
    // Loaded after, it would be racing the thing it is supposed to watch.
    const inline = MARKUP.indexOf("__browserCadAlive");
    const app = MARKUP.indexOf('src="/src/main.ts"');
    expect(inline).toBeGreaterThan(-1);
    expect(app).toBeGreaterThan(inline);
  });

  it("is answered by the app as its first act", () => {
    // After any element lookup, a missing element would throw first and the
    // watchdog would report "the app did not start" — true, but it would bury
    // the real message, which names the selector.
    const alive = MAIN.indexOf("__browserCadAlive");
    const firstLookup = MAIN.indexOf("requireElement(");
    expect(alive).toBeGreaterThan(-1);
    expect(alive).toBeLessThan(firstLookup);
  });
});
