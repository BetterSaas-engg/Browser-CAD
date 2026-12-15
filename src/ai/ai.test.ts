/*
 * No real API calls anywhere in this file, and no kernel either.
 *
 * The endpoint handler takes its `callModel` as a dependency, the client takes
 * its `fetch`, and — new with the script lane — it takes `tryScript` too, so the
 * "does this build?" step is a fake here as well. If a test in this file ever
 * needs a key or an OpenCascade instance to pass, something has been wired
 * wrong. The worked example *is* built for real, in `example.kernel.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { SYMBOLS } from "../shapes/symbols";
import { DESIGN_VERSION, isScriptDesign } from "../design";
import { API_GROUPS, SCRIPT_CONVENTIONS } from "../script/apiDocs";
import { MAX_SCRIPT_CHARACTERS } from "../script/sandbox";
import { EXAMPLE_DESCRIPTION, EXAMPLE_SCRIPT, buildInstructions } from "./instructions";
import { readScriptAnswer } from "./aiAnswer";
import { generateDesign } from "./generateDesign";
import type { ScriptTrial } from "./generateDesign";
import { DEFAULT_MODEL, buildPrompt, handleGenerate } from "./aiEndpoint.node";
import type { CallModelArgs, GenerateDeps } from "./aiEndpoint.node";
import { GENERATE_PATH, MAX_DESCRIPTION_CHARACTERS } from "./aiTypes";
import { describeCost, dollarsFor, totalUsage } from "./cost";

/** A script that would build, as far as anything in this file can tell. */
const GOOD_SCRIPT = "return box(40, 30, 20);";

/** A model reply with made-up token counts, which is what callModel returns now. */
const replied = (text: string) => ({ text, usage: { inputTokens: 2500, outputTokens: 300 } });

/** A reply in the shape the instructions ask for: prose, then a fenced script. */
const answer = (script = GOOD_SCRIPT, note = "Assumed 2 mm walls."): string =>
  `${note}\n\n\`\`\`js\n${script}\n\`\`\`\n`;

/** A fake endpoint that hands back a queued series of replies. */
function fakeFetch(replies: { body?: unknown; status?: number; throws?: unknown }[]): {
  impl: typeof fetch;
  calls: unknown[];
} {
  const calls: unknown[] = [];
  let index = 0;
  const impl = (async (_url: unknown, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)));
    const reply = replies[index++] ?? { body: { error: "no reply queued" }, status: 500 };
    if (reply.throws) throw reply.throws;
    return {
      ok: (reply.status ?? 200) < 400,
      status: reply.status ?? 200,
      json: async () => reply.body,
    } as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

/** A script trial that accepts everything. */
const alwaysBuilds: ScriptTrial = async () => ({ ok: true });

/** A script trial that refuses, with a reason, a set number of times. */
function failsTimes(times: number, problem: string): ScriptTrial & { seen: string[] } {
  const seen: string[] = [];
  let left = times;
  const trial = (async (source: string) => {
    seen.push(source);
    if (left-- > 0) return { ok: false as const, problem };
    return { ok: true as const };
  }) as ScriptTrial & { seen: string[] };
  trial.seen = seen;
  return trial;
}

/** Run a generation against queued replies. */
async function run(
  description: string,
  replies: Parameters<typeof fakeFetch>[0],
  isDev = true,
  tryScript: ScriptTrial = alwaysBuilds,
) {
  const { impl, calls } = fakeFetch(replies);
  const outcome = await generateDesign({ description, isDev, tryScript, fetchImpl: impl });
  return { outcome, calls };
}

describe("the instructions, generated from the API's own documentation", () => {
  const instructions = buildInstructions({ symbols: SYMBOLS });

  it("states every function the API actually provides", () => {
    // The whole point of generating these: a function added to the API reaches
    // the model without anyone remembering to update a prompt, and one that was
    // never implemented cannot be advertised.
    for (const group of API_GROUPS) {
      for (const entry of group.entries) {
        expect(instructions, entry.name).toContain(entry.signature);
      }
    }
  });

  it("states every convention", () => {
    for (const line of SCRIPT_CONVENTIONS) {
      expect(instructions).toContain(line);
    }
  });

  it("names every symbol, with its character", () => {
    for (const symbol of SYMBOLS) {
      expect(instructions).toContain(symbol.character);
      expect(instructions).toContain(symbol.label);
    }
  });

  it("says what a script may not do, and what it must return", () => {
    expect(instructions).toMatch(/must\s+`?return`?\s+one solid/i);
    expect(instructions).toMatch(/import/);
    expect(instructions).toMatch(/refused before it runs/);
    expect(instructions).toContain(MAX_SCRIPT_CHARACTERS.toLocaleString());
  });

  it("asks for a fenced block with the prose outside it", () => {
    expect(instructions).toMatch(/```js code block/);
    expect(instructions).toMatch(/outside/);
  });

  it("carries the advice that stops the common failures", () => {
    // Each of these is a real failure mode: a 3D fillet that will not take, a
    // hole cut out of a solid when the sketch would have done, an engraving at
    // the wrong height.
    expect(instructions).toMatch(/smaller than half the thinnest wall/);
    expect(instructions).toMatch(/Cut holes in the sketch/);
    expect(instructions).toMatch(/H - D/);
  });

  it("grows when the API does, so nothing has to be remembered", () => {
    const withExtra = buildInstructions({
      symbols: [...SYMBOLS, { character: "☀", label: "Sun", outline: { loops: [] }, capHeightRatio: 1, baselineRatio: 0 }],
    });
    expect(withExtra.length).toBeGreaterThan(instructions.length);
    expect(withExtra).toContain("☀");
  });

  it("does not describe the old JSON format any more", () => {
    // D74 replaced it. Leaving stale format talk in a prompt is how a model ends
    // up producing a mixture of the two.
    expect(instructions).not.toMatch(/"shapeId"/);
    expect(instructions).not.toMatch(/"items"/);
    expect(instructions).not.toMatch(/rotationZ/);
  });
});

describe("the worked example in the instructions", () => {
  const instructions = buildInstructions({ symbols: SYMBOLS });

  it("appears in full, with the description it answers", () => {
    expect(instructions).toContain(EXAMPLE_DESCRIPTION);
    expect(instructions).toContain(EXAMPLE_SCRIPT.trim());
  });

  it("reads back as a valid answer through the real reader", () => {
    // An example that could not itself be parsed would be teaching a format the
    // reader rejects.
    const parsed = readScriptAnswer(`Some prose.\n\n\`\`\`js\n${EXAMPLE_SCRIPT}\`\`\``);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.answer.source.trim()).toBe(EXAMPLE_SCRIPT.trim());
  });

  it("passes the checks a generated script has to pass", () => {
    expect(EXAMPLE_SCRIPT.length).toBeLessThan(MAX_SCRIPT_CHARACTERS);
    expect(EXAMPLE_SCRIPT).not.toMatch(/\bimport\b/);
    expect(EXAMPLE_SCRIPT).toMatch(/return /);
  });

  it("demonstrates the things worth demonstrating", () => {
    // A parameter, a hole cut in the sketch, an engraving at H − D, a selector,
    // and a note. Each is something the model otherwise gets wrong.
    expect(EXAMPLE_SCRIPT).toMatch(/param\(/);
    expect(EXAMPLE_SCRIPT).toMatch(/\.cut\(circle\(/);
    expect(EXAMPLE_SCRIPT).toMatch(/thickness - engraving/);
    expect(EXAMPLE_SCRIPT).toMatch(/fillet\(.*e => e\./);
    expect(EXAMPLE_SCRIPT).toMatch(/note\("/);
  });

  it("uses only functions the API documents", () => {
    // Every call in the example has to exist. A plausible-looking invention in
    // the one example the model is shown would be copied straight back.
    const called = [...EXAMPLE_SCRIPT.matchAll(/(?:^|[^.\w])([a-z][a-zA-Z]*)\s*\(/g)].map((m) => m[1]);
    const documented = new Set(
      API_GROUPS.flatMap((group) => group.entries.map((entry) => entry.name.split(".").pop() ?? "")),
    );
    const languageBuiltins = new Set(["if", "for", "while", "return", "function", "catch", "switch"]);
    for (const name of called) {
      if (languageBuiltins.has(name)) continue;
      expect(documented.has(name), `${name} is called in the example`).toBe(true);
    }
  });
});

describe("reading the reply", () => {
  it("takes the script out of a fenced block and the prose from around it", () => {
    const parsed = readScriptAnswer("I assumed 2 mm walls.\n\n```js\nreturn box(1, 1, 1);\n```");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.answer.source).toBe("return box(1, 1, 1);");
    expect(parsed.answer.assumptions).toBe("I assumed 2 mm walls.");
  });

  it.each(["js", "javascript", "JavaScript", ""])("accepts a %s fence tag", (tag) => {
    const parsed = readScriptAnswer(`\`\`\`${tag}\nreturn box(1, 1, 1);\n\`\`\``);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.answer.source).toBe("return box(1, 1, 1);");
  });

  it("collects prose from both sides of the fence", () => {
    const parsed = readScriptAnswer("Before.\n```js\nreturn box(1,1,1);\n```\nAfter.");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.answer.assumptions).toContain("Before.");
    expect(parsed.answer.assumptions).toContain("After.");
  });

  it("accepts a bare script with no fence at all", () => {
    // Spending the retry on missing punctuation would be absurd.
    const parsed = readScriptAnswer("const w = 40;\nreturn box(w, 10, 10);");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.answer.source).toContain("return box(w, 10, 10);");
    expect(parsed.answer.assumptions).toBe("");
  });

  it("keeps the script's own formatting, which is part of its meaning", () => {
    const script = "const w = 40;\n\n// a comment\nif (w > 10) {\n  return box(w, 1, 1);\n}\nreturn box(1,1,1);";
    const parsed = readScriptAnswer(`\`\`\`js\n${script}\n\`\`\``);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.answer.source).toBe(script);
  });

  it("refuses a reply with no script in it, and says what to do", () => {
    const parsed = readScriptAnswer("I am afraid I cannot design that for you.");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.problem).toMatch(/no script/i);
    expect(parsed.problem).toMatch(/```js/);
  });

  it("refuses an empty reply or an empty block", () => {
    expect(readScriptAnswer("   ").ok).toBe(false);
    expect(readScriptAnswer("```js\n\n```").ok).toBe(false);
  });
});

describe("a script that builds is loaded", () => {
  it("returns a script design and the assumptions, in one attempt", async () => {
    const { outcome, calls } = await run("a name tag", [{ body: { text: answer() } }]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.attempts).toBe(1);
    expect(outcome.assumptions).toBe("Assumed 2 mm walls.");
    expect(isScriptDesign(outcome.design)).toBe(true);
    expect(outcome.design.script.source).toBe(GOOD_SCRIPT);
    expect(outcome.design.version).toBe(DESIGN_VERSION);
    // A fresh script declares its own parameters on the first run.
    expect(outcome.design.script.params).toEqual({});
    expect(calls).toHaveLength(1);
  });

  it("sends the generated instructions, not a hand-written prompt", async () => {
    const { calls } = await run("a name tag", [{ body: { text: answer() } }]);
    const sent = calls[0] as { system: string; description: string };
    expect(sent.description).toBe("a name tag");
    expect(sent.system).toBe(buildInstructions({ symbols: SYMBOLS }));
  });

  it("asks the kernel whether the script builds, before handing it back", async () => {
    // The point of the whole arrangement: nothing is applied until something
    // has actually run it (D75).
    const trial = failsTimes(0, "");
    await run("a tag", [{ body: { text: answer() } }], true, trial);
    expect(trial.seen).toEqual([GOOD_SCRIPT]);
  });

  it("refuses a script containing import without asking the kernel", async () => {
    // The cheap local check first: no point spending a round trip on a script
    // that is refused before it runs.
    const trial = failsTimes(0, "");
    const { outcome } = await run(
      "a tag",
      [
        { body: { text: answer('const fs = await import("node:fs");\nreturn box(1,1,1);') } },
        { body: { text: answer() } },
      ],
      true,
      trial,
    );
    expect(outcome.ok).toBe(true);
    // Only the second, clean script reached the kernel.
    expect(trial.seen).toEqual([GOOD_SCRIPT]);
  });
});

describe("one retry, carrying the kernel's exact reason", () => {
  const BAD = "return box(40, 30, 10).fillet(8);";
  const REASON =
    "This script did not build a valid solid: the geometry is not valid — most often an " +
    "outline that crosses itself.";

  it("retries exactly once and loads the corrected script", async () => {
    const trial = failsTimes(1, REASON);
    const { outcome, calls } = await run(
      "a rounded plate",
      [{ body: { text: answer(BAD) } }, { body: { text: answer(GOOD_SCRIPT) } }],
      true,
      trial,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.attempts).toBe(2);
    expect(outcome.design.script.source).toBe(GOOD_SCRIPT);
    expect(calls).toHaveLength(2);
  });

  it("sends the kernel's message verbatim, not a paraphrase", async () => {
    // A paraphrase would be a second chance to be wrong about what was wrong.
    const { calls } = await run(
      "a rounded plate",
      [{ body: { text: answer(BAD) } }, { body: { text: answer(GOOD_SCRIPT) } }],
      true,
      failsTimes(1, REASON),
    );
    const retry = calls[1] as { priorError: string; priorAnswer: string };
    expect(retry.priorError).toBe(REASON);
    // And the script that produced it, so the line numbers line up.
    expect(retry.priorAnswer).toBe(BAD);
  });

  it("puts that reason into the prompt the endpoint builds", () => {
    const prompt = buildPrompt({
      description: "a rounded plate",
      system: "…",
      priorError: REASON,
      priorAnswer: BAD,
    });
    expect(prompt).toContain(REASON);
    expect(prompt).toContain(BAD);
    expect(prompt).toMatch(/Fix that specific problem/);
  });

  it("does not retry a transport failure, which a geometry error cannot fix", async () => {
    const { outcome, calls } = await run("a tag", [{ body: { error: "Rate limited" }, status: 429 }]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.attempts).toBe(1);
    expect(outcome.problem).toBe("Rate limited");
    expect(calls).toHaveLength(1);
  });
});

describe("two failures give up visibly", () => {
  it("reports the second reason and leaves the design alone", async () => {
    const { outcome, calls } = await run(
      "something impossible",
      [{ body: { text: answer("return box(1,1,1).fillet(99);") } }, { body: { text: answer("return box(1,1,1).fillet(98);") } }],
      true,
      failsTimes(2, "Could not round the edges of a solid."),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.attempts).toBe(2);
    expect(outcome.problem).toMatch(/did not build, twice/i);
    expect(outcome.problem).toMatch(/Could not round the edges/);
    expect(outcome.problem).toMatch(/has not been touched/);
    expect(calls).toHaveLength(2);
  });

  it("gives up the same way on two unreadable replies", async () => {
    const { outcome } = await run("a tag", [
      { body: { text: "I cannot help with that." } },
      { body: { text: "Still no." } },
    ]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problem).toMatch(/no script/i);
  });
});

describe("the raw replies, for diagnosing a failure", () => {
  it("keeps every attempt, with the reason each was rejected", async () => {
    const { outcome } = await run(
      "a tag",
      [{ body: { text: answer("return box(1,1,1).fillet(99);") } }, { body: { text: answer() } }],
      true,
      failsTimes(1, "Could not round the edges of a solid."),
    );
    expect(outcome.transcript).toHaveLength(2);
    expect(outcome.transcript[0].problem).toMatch(/round the edges/);
    expect(outcome.transcript[0].raw).toContain("fillet(99)");
    expect(outcome.transcript[1].problem).toBeUndefined();
  });

  it("records a transport failure without a reply to show", async () => {
    const { outcome } = await run("a tag", [{ throws: new TypeError("Failed to fetch") }]);
    expect(outcome.transcript).toHaveLength(1);
    expect(outcome.transcript[0].raw).toBe("");
    expect(outcome.transcript[0].problem).toMatch(/Could not reach the dev server/);
  });

  it("never carries the key, a header, or anything but the reply text", async () => {
    // This panel is the one place a leak would be shown to a human, so it is
    // the one place worth asserting about (D65).
    const { outcome } = await run("a tag", [{ body: { text: answer() } }]);
    const dump = JSON.stringify(outcome);
    for (const secret of ["sk-ant-", "x-api-key", "authorization", "ANTHROPIC_API_KEY"]) {
      expect(dump.toLowerCase()).not.toContain(secret.toLowerCase());
    }
  });
});

describe("the endpoint, with no network", () => {
  const deps = (over: Partial<GenerateDeps> = {}): GenerateDeps => ({
    apiKey: "sk-ant-test-not-a-real-key",
    model: DEFAULT_MODEL,
    callModel: async () => replied(answer()),
    ...over,
  });

  const body = {
    description: "a name tag",
    system: "instructions",
  };

  it("says clearly that no key is configured, and how to fix it", async () => {
    const result = await handleGenerate(body, deps({ apiKey: undefined }));
    expect(result.status).toBe(503);
    expect(result.body.reason).toBe("no-key");
    expect(result.body.error).toMatch(/ANTHROPIC_API_KEY/);
    expect(result.body.error).toMatch(/\.env\.local/);
    expect(result.body.error).toMatch(/restart/i);
  });

  it("checks for the key before anything else, so no call is attempted", async () => {
    const callModel = vi.fn();
    await handleGenerate(body, deps({ apiKey: "", callModel }));
    expect(callModel).not.toHaveBeenCalled();
  });

  it("never puts the key in the reply", async () => {
    const key = "sk-ant-secret-value-12345";
    const result = await handleGenerate(
      body,
      deps({
        apiKey: key,
        callModel: async () => {
          throw new Error("boom");
        },
      }),
    );
    expect(JSON.stringify(result)).not.toContain(key);
  });

  it("passes the key to the model call and nowhere else", async () => {
    let seen: CallModelArgs | undefined;
    await handleGenerate(
      body,
      deps({
        callModel: async (args) => {
          seen = args;
          return replied(answer());
        },
      }),
    );
    expect(seen?.apiKey).toBe("sk-ant-test-not-a-real-key");
    expect(seen?.model).toBe(DEFAULT_MODEL);
  });

  it("defaults to the current Sonnet", () => {
    // Pinned so a stale id cannot drift in unnoticed — a wrong model id fails
    // as a 404 on the first real request, which no mocked test would catch.
    // Verified against the live API on 2026-12-14.
    expect(DEFAULT_MODEL).toBe("claude-sonnet-5-5");
  });

  it("refuses an empty or overlong description", async () => {
    const empty = await handleGenerate({ ...body, description: "   " }, deps());
    expect(empty.status).toBe(400);
    expect(empty.body.error).toMatch(/Describe the part/);

    const huge = await handleGenerate(
      { ...body, description: "x".repeat(MAX_DESCRIPTION_CHARACTERS + 1) },
      deps(),
    );
    expect(huge.status).toBe(400);
    expect(huge.body.reason).toBe("too-large");
  });

  it("refuses a body with no instructions, or no body at all", async () => {
    expect((await handleGenerate({ description: "x" }, deps())).status).toBe(400);
    expect((await handleGenerate({ ...body, system: "" }, deps())).status).toBe(400);
    expect((await handleGenerate("not an object", deps())).status).toBe(400);
  });

  it("caps an oversized reply rather than handing it on", async () => {
    const result = await handleGenerate(body, deps({ callModel: async () => replied("x".repeat(70_000)) }));
    expect(result.status).toBe(502);
    expect(result.body.reason).toBe("too-large");
  });

  it("passes a good reply straight through, unparsed", async () => {
    const text = answer();
    const result = await handleGenerate(body, deps({ callModel: async () => replied(text) }));
    expect(result.status).toBe(200);
    // The endpoint does not know what a design is — it returns the raw text and
    // lets the page be the authority (D59).
    expect(result.body.text).toBe(text);
  });
});

describe("dev mode only", () => {
  it("says so, and makes no request at all", async () => {
    const { outcome, calls } = await run("a name tag", [], false);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problem).toMatch(/only available in dev mode/i);
    expect(outcome.problem).toMatch(/npm run dev/);
    expect(calls).toHaveLength(0);
  });

  it("explains a missing endpoint as a dev server that needs restarting", async () => {
    const notFound = vi.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => {
        throw new Error("not json");
      },
    })) as unknown as typeof fetch;

    const outcome = await generateDesign({
      description: "a tag",
      isDev: true,
      tryScript: alwaysBuilds,
      fetchImpl: notFound,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problem).toMatch(/no AI endpoint/);
    expect(outcome.problem).toMatch(/Restart/);
  });

  it("explains an unreachable dev server", async () => {
    const dead = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    const outcome = await generateDesign({
      description: "a tag",
      isDev: true,
      tryScript: alwaysBuilds,
      fetchImpl: dead,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problem).toMatch(/Could not reach the dev server/);
    expect(outcome.problem).toMatch(/npm run dev/);
  });

  it("posts to the endpoint path the plugin serves", async () => {
    const seen: (string | URL | Request)[] = [];
    const spy = vi.fn(async (url: string | URL | Request) => {
      seen.push(url);
      return { ok: true, status: 200, json: async () => ({ text: answer() }) } as Response;
    }) as unknown as typeof fetch;

    await generateDesign({
      description: "a tag",
      isDev: true,
      tryScript: alwaysBuilds,
      fetchImpl: spy,
    });
    expect(seen[0]).toBe(GENERATE_PATH);
  });

  it("refuses a blank or overlong description before any request", async () => {
    const blank = await run("   ", [], true);
    expect(blank.outcome.ok).toBe(false);
    expect(blank.calls).toHaveLength(0);

    const huge = await run("x".repeat(MAX_DESCRIPTION_CHARACTERS + 1), [], true);
    expect(huge.outcome.ok).toBe(false);
    expect(huge.calls).toHaveLength(0);
  });
});

/*
 * ---------------------------------------------------------------------------
 * The look-at-it round (D88)
 * ---------------------------------------------------------------------------
 */

/** Three pretend renderings. */
const VIEWS = [
  { name: "front", base64: "AAAA" },
  { name: "side", base64: "BBBB" },
  { name: "three-quarter", base64: "CCCC" },
];

const CAT = "return blob([{ ball: 40, at: [0, 0, 20] }], { blend: 6 });";
const BETTER_CAT =
  "return blob([{ ellipsoid: [60, 34, 34], at: [0, 0, 30] }, { cone: [16, 0.5], from: [0,8,48], to: [2,12,66] }], { blend: 7 });";

/** A reply that criticises and sends a corrected script. */
const revision = (critique: string, script: string): string =>
  `${critique}\n\n\`\`\`js\n${script}\n\`\`\``;

async function runWithReview(
  replies: Parameters<typeof fakeFetch>[0],
  options: { views?: typeof VIEWS; tryScript?: ScriptTrial } = {},
) {
  const { impl, calls } = fakeFetch(replies);
  const outcome = await generateDesign({
    description: "a cartoon cat figurine about 90 mm tall",
    isDev: true,
    tryScript: options.tryScript ?? alwaysBuilds,
    renderViews: async () => options.views ?? VIEWS,
    fetchImpl: impl,
  });
  return { outcome, calls };
}

describe("showing Claude what it built", () => {
  it("sends the pictures and the script it is looking at", async () => {
    const { calls } = await runWithReview([
      { body: { text: answer(CAT) } },
      { body: { text: "LOOKS RIGHT" } },
    ]);
    expect(calls).toHaveLength(2);
    const review = calls[1] as { images: typeof VIEWS; priorScript: string; description: string };
    expect(review.images).toEqual(VIEWS);
    expect(review.priorScript).toBe(CAT);
    // The original description goes with them: the question is whether it looks
    // like *that*, and the pictures alone cannot say.
    expect(review.description).toContain("cartoon cat");
  });

  it("keeps the original when Claude says it looks right", async () => {
    /*
     * The case that must not go wrong. A model asked "fix this" will always
     * find something; the prompt asks for a verdict first, and a verdict of
     * "right" has to mean the design is left alone.
     */
    const { outcome } = await runWithReview([
      { body: { text: answer(CAT) } },
      { body: { text: "LOOKS RIGHT" } },
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.design.script.source).toBe(CAT);
    expect(outcome.review).toEqual({ verdict: "looks-right" });
  });

  it("takes the revision when Claude says it is wrong and sends a better one", async () => {
    const { outcome } = await runWithReview([
      { body: { text: answer(CAT) } },
      { body: { text: revision("The ears are round and the body is a ball.", BETTER_CAT) } },
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.design.script.source).toBe(BETTER_CAT);
    expect(outcome.review).toEqual({
      verdict: "revised",
      critique: "The ears are round and the body is a ball.",
    });
    // The critique joins the note, because it says what changed and why.
    expect(outcome.assumptions).toContain("The ears are round");
    expect(outcome.assumptions).toContain("Assumed 2 mm walls");
  });

  it("keeps the original when the revision does not build", async () => {
    // The original is known to build; a revision is not. Falling back is the
    // only safe direction, and the critique is still worth reading.
    const trial: ScriptTrial = async (source) =>
      source === BETTER_CAT ? { ok: false, problem: "Could not round the edges." } : { ok: true };
    const { outcome } = await runWithReview(
      [
        { body: { text: answer(CAT) } },
        { body: { text: revision("Too round.", BETTER_CAT) } },
      ],
      { tryScript: trial },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.design.script.source).toBe(CAT);
    expect(outcome.review).toEqual({
      verdict: "revision-failed",
      critique: "Too round.",
      problem: "Could not round the edges.",
    });
  });

  it("keeps the original when the review request itself fails", async () => {
    const { outcome } = await runWithReview([
      { body: { text: answer(CAT) } },
      { body: { error: "Rate limited" }, status: 429 },
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.design.script.source).toBe(CAT);
    expect(outcome.review?.verdict).toBe("not-run");
  });

  it("skips the round when there is nothing to render with", async () => {
    // A page without WebGL, or a caller that did not ask for it. The generation
    // succeeds and says the check did not happen, rather than being silent
    // about it — silence would read as "it passed".
    const { outcome, calls } = await run("a cat", [{ body: { text: answer(CAT) } }]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.review).toEqual({
      verdict: "not-run",
      why: "this page cannot render the part",
    });
    expect(calls).toHaveLength(1);
  });

  it("skips the round when nothing could be rendered", async () => {
    const { outcome, calls } = await runWithReview([{ body: { text: answer(CAT) } }], { views: [] });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.review).toEqual({
      verdict: "not-run",
      why: "the part could not be rendered",
    });
    expect(calls).toHaveLength(1);
  });

  it("never asks twice, however much Claude wants to keep going", async () => {
    // One round. A third call would be a model talking itself into changes.
    const { calls } = await runWithReview([
      { body: { text: answer(CAT) } },
      { body: { text: revision("Still not right.", BETTER_CAT) } },
      { body: { text: revision("And again.", CAT) } },
    ]);
    expect(calls).toHaveLength(2);
  });

  it("does not review a script that never built", async () => {
    // Nothing to photograph, and nothing to ask about.
    const { outcome, calls } = await runWithReview(
      [{ body: { text: answer(CAT) } }, { body: { text: answer(CAT) } }],
      { tryScript: failsTimes(2, "Could not round the edges.") },
    );
    expect(outcome.ok).toBe(false);
    expect(calls).toHaveLength(2);
  });
});

describe("what a generation cost", () => {
  it("adds up every call the API charged for", async () => {
    const { outcome } = await runWithReview([
      { body: { text: answer(CAT), usage: { inputTokens: 2600, outputTokens: 400 } } },
      { body: { text: "LOOKS RIGHT", usage: { inputTokens: 3100, outputTokens: 20 } } },
    ]);
    expect(outcome.usage).toEqual([
      { inputTokens: 2600, outputTokens: 400 },
      { inputTokens: 3100, outputTokens: 20 },
    ]);
  });

  it("reports usage on a failure too, because a failure still costs money", async () => {
    const { outcome } = await run("a cat", [
      { body: { text: "no script here", usage: { inputTokens: 2600, outputTokens: 30 } } },
      { body: { text: "still none", usage: { inputTokens: 2700, outputTokens: 25 } } },
    ]);
    expect(outcome.ok).toBe(false);
    expect(outcome.usage).toHaveLength(2);
  });

  it("prices it from the tokens rather than guessing", () => {
    // $2 per million in, $10 per million out, checked on 2026-12-15.
    expect(dollarsFor({ inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(12, 6);
    expect(
      dollarsFor(
        totalUsage([
          { inputTokens: 2600, outputTokens: 400 },
          { inputTokens: 3100, outputTokens: 20 },
        ]),
      ),
    ).toBeCloseTo((5700 * 2) / 1e6 + (420 * 10) / 1e6, 9);
  });

  it("shows cents below a dollar, because a tenth of a cent reads as nothing", () => {
    expect(describeCost({ inputTokens: 5700, outputTokens: 420 }, 2)).toBe(
      "1.6¢ — 2 calls, 5,700 in / 420 out",
    );
    expect(describeCost({ inputTokens: 2_000_000, outputTokens: 0 }, 9)).toMatch(/^\$4\.00 — 9 calls/);
  });

  it("says nothing at all when no call was made", () => {
    expect(totalUsage([])).toEqual({ inputTokens: 0, outputTokens: 0 });
  });
});
