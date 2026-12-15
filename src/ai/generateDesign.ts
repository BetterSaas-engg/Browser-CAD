/**
 * Asking for a design, and deciding whether to believe the answer.
 *
 * This runs in the page. It builds the instructions from the API's own
 * documentation, posts them to the dev-server endpoint, and then — the part
 * that changed with the script lane — **has the worker try the script before
 * anything is applied**.
 *
 * That is the whole shape of this module, and it is worth being clear about
 * why. When the answer was JSON (D58), `designFile.ts` could judge it here in
 * the page, synchronously, and a rejection could be sent back for one retry
 * (D62). A script cannot be judged that way: whether it works is only knowable
 * by running it, and only the worker can run it. The choice was to apply it and
 * let the build fail in front of the user, or to try it first. Trying it first
 * means:
 *
 *  - the user's current design is never replaced by something broken, and
 *  - the model gets told what actually went wrong — "a fillet radius must be
 *    smaller than half the thinnest wall", "that selector matched no edges" —
 *    which is a far better retry than any text-level check could produce.
 *
 * D62 said build errors get no retry, on the grounds that a kernel error needs a
 * different design rather than a corrected field. That was right about JSON
 * items and wrong about scripts: a fillet radius is exactly the sort of thing a
 * model fixes on being told, and it is the most common way a generated script
 * fails. See D75.
 *
 * No DOM: the caller does the talking, and passes in how to try a script.
 * Vitest drives this with a fake fetch and a fake runner.
 */
import { DESIGN_VERSION } from "../design";
import type { ScriptDesign } from "../design";
import { SYMBOLS } from "../shapes/symbols";
import { checkSource } from "../script/sandbox";
import { buildInstructions } from "./instructions";
import { readScriptAnswer } from "./aiAnswer";
import { GENERATE_PATH, MAX_DESCRIPTION_CHARACTERS, REQUEST_TIMEOUT_MS } from "./aiTypes";
import { LOOKS_RIGHT } from "./reviewSentinel";
import type { GenerateRequest, GenerateResponse, TokenUsage } from "./aiTypes";

/**
 * One attempt, kept for the page's "Show details" section.
 *
 * `raw` is the model's reply text exactly as the endpoint handed it over — the
 * endpoint returns only that text, never headers and never the key, so there is
 * nothing here to redact. A test pins that.
 */
export interface AttemptRecord {
  attempt: number;
  /** The reply text, or the transport failure if there was no reply. */
  raw: string;
  /** Why this attempt was rejected. Absent if it was accepted. */
  problem?: string;
}

export type GenerateOutcome =
  | {
      ok: true;
      design: ScriptDesign;
      assumptions: string;
      attempts: number;
      transcript: AttemptRecord[];
      /** Every call this generation made, so the page can price it. */
      usage: TokenUsage[];
      /** What the look-at-it round concluded, if it ran at all (D88). */
      review?: ReviewOutcome;
    }
  | {
      ok: false;
      problem: string;
      attempts: number;
      transcript: AttemptRecord[];
      usage: TokenUsage[];
    };

/** What happened when Claude was shown what it had built. */
export type ReviewOutcome =
  | { verdict: "looks-right" }
  | { verdict: "revised"; critique: string }
  | { verdict: "revision-failed"; critique: string; problem: string }
  | { verdict: "not-run"; why: string };

/** Whether a script builds, as only the kernel can say. */
export type ScriptTrial = (source: string) => Promise<{ ok: true } | { ok: false; problem: string }>;

/** A picture of what a script built. */
export interface Snapshot {
  name: string;
  base64: string;
}

/**
 * Render a script's result from a few angles, for the look-at-it round.
 *
 * Returns nothing when there is no way to render — no WebGL, or a caller that
 * does not want the round at all. An empty list skips the review rather than
 * failing the generation.
 */
export type ScriptViews = (source: string) => Promise<Snapshot[]>;

export interface GenerateOptions {
  description: string;
  /**
   * Whether the dev-server endpoint can exist at all.
   *
   * Passed in rather than read from `import.meta.env` here so the tests can
   * exercise both paths without a build.
   */
  isDev: boolean;
  /** How to find out whether a script builds. The worker, in the real app. */
  tryScript: ScriptTrial;
  /**
   * How to photograph what a script built, for the look-at-it round.
   *
   * Left out, and the round does not happen — which is what the tests of the
   * build-and-retry loop do, and what a page without WebGL would do.
   */
  renderViews?: ScriptViews;
  /** Replaced in tests. Defaults to the real one. */
  fetchImpl?: typeof fetch;
  /** Called before each attempt, so the UI can say what is happening. */
  onAttempt?(attempt: number): void;
}

/** One round trip to the endpoint. Network and HTTP shape only — no judgement. */
async function askOnce(
  request: GenerateRequest,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; text: string; usage?: TokenUsage } | { ok: false; problem: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetchImpl(GENERATE_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      signal: controller.signal,
    });
  } catch (error) {
    // An abort is our own timeout firing, which is worth distinguishing from
    // the dev server being gone.
    if (error instanceof Error && error.name === "AbortError") {
      return {
        ok: false,
        problem: `No answer within ${Math.round(REQUEST_TIMEOUT_MS / 1000)} seconds. The request was given up on.`,
      };
    }
    return {
      ok: false,
      problem:
        "Could not reach the dev server. Is `npm run dev` still running? " +
        `(${error instanceof Error ? error.message : error})`,
    };
  } finally {
    clearTimeout(timer);
  }

  let body: GenerateResponse;
  try {
    body = (await response.json()) as GenerateResponse;
  } catch {
    // A 404 with an HTML body is what you get from a build served statically,
    // or from a dev server started before this plugin existed.
    return {
      ok: false,
      problem:
        response.status === 404
          ? "The dev server has no AI endpoint. Restart `npm run dev` to pick it up."
          : `The dev server replied with ${response.status} and nothing readable.`,
    };
  }

  if (!response.ok || body.error) {
    return { ok: false, problem: body.error ?? `The dev server replied with ${response.status}.` };
  }
  if (typeof body.text !== "string" || body.text.trim() === "") {
    return { ok: false, problem: "The dev server returned an empty answer." };
  }
  return { ok: true, text: body.text, usage: body.usage };
}

/**
 * Ask for a design, try it, and retry once if it did not build.
 *
 * Returns the script and the assumptions note, or the reason it could not be
 * had. It never partially applies anything — the caller holds the current
 * design and only replaces it on success.
 */
export async function generateDesign({
  description,
  isDev,
  tryScript,
  renderViews,
  fetchImpl = fetch,
  onAttempt,
}: GenerateOptions): Promise<GenerateOutcome> {
  /** Every call's tokens, so the page can price the whole generation. */
  const usage: TokenUsage[] = [];

  if (!isDev) {
    return {
      ok: false,
      attempts: 0,
      transcript: [],
      usage,
      problem:
        "Generating a design is only available in dev mode, because it needs the " +
        "local endpoint that holds the API key. Run `npm run dev` and use that page.",
    };
  }
  if (description.trim() === "") {
    return {
      ok: false,
      attempts: 0,
      transcript: [],
      usage,
      problem: "Describe the part you want first.",
    };
  }
  if (description.length > MAX_DESCRIPTION_CHARACTERS) {
    return {
      ok: false,
      attempts: 0,
      transcript: [],
      usage,
      problem:
        `That description is ${description.length.toLocaleString()} characters; ` +
        `the limit is ${MAX_DESCRIPTION_CHARACTERS.toLocaleString()}.`,
    };
  }

  const system = buildInstructions({ symbols: SYMBOLS });

  let priorError: string | undefined;
  let priorAnswer: string | undefined;
  /** Every attempt, for the page's details section. */
  const transcript: AttemptRecord[] = [];

  // Two attempts at most: the first, and one retry carrying the exact reason
  // the script did not build. A third would mostly buy a third variation on the
  // same misunderstanding, and each one costs real money and real seconds.
  for (let attempt = 1; attempt <= 2; attempt++) {
    onAttempt?.(attempt);

    const reply = await askOnce({ description, system, priorError, priorAnswer }, fetchImpl);
    if (!reply.ok) {
      // A transport or API failure is not something a retry with a geometry
      // error would fix, so it stops here.
      transcript.push({ attempt, raw: "", problem: reply.problem });
      return { ok: false, attempts: attempt, transcript, usage, problem: reply.problem };
    }
    if (reply.usage) usage.push(reply.usage);

    const envelope = readScriptAnswer(reply.text);

    /** Why this attempt is no good, or null if it is fine. */
    let problem: string | null = null;
    if (!envelope.ok) {
      problem = envelope.problem;
    } else {
      // The cheap local checks first — length, and the refusal of `import`.
      // No point spending a kernel round trip on a script that cannot run.
      problem = checkSource(envelope.answer.source);
      if (problem === null) {
        const trial = await tryScript(envelope.answer.source);
        problem = trial.ok ? null : trial.problem;
      }
    }

    if (problem === null && envelope.ok) {
      transcript.push({ attempt, raw: reply.text });

      /*
       * The script builds. Now look at it (D88).
       *
       * Everything up to here answers "does this run"; nothing answers "is this
       * a cat". One extra round, with pictures, and the answer is either the
       * sentinel or a corrected script.
       */
      const reviewed = await reviewLook({
        description,
        system,
        source: envelope.answer.source,
        assumptions: envelope.answer.assumptions.trim(),
        renderViews,
        tryScript,
        fetchImpl,
        usage,
        transcript,
        attempt,
      });

      return {
        ok: true,
        design: {
          version: DESIGN_VERSION,
          script: { source: reviewed.source, params: {} },
        },
        assumptions: reviewed.assumptions,
        attempts: attempt,
        transcript,
        usage,
        review: reviewed.review,
      };
    }

    const why = problem ?? "The reply could not be read.";
    transcript.push({ attempt, raw: reply.text, problem: why });
    priorError = why;
    // The script as it was tried, so the line numbers in the error line up with
    // what the model is being shown.
    priorAnswer = envelope.ok ? envelope.answer.source.slice(0, 6_000) : undefined;

    if (attempt === 2) {
      return {
        ok: false,
        attempts: attempt,
        transcript,
        usage,
        problem:
          "Claude's script did not build, twice. " +
          `The second attempt failed with: ${why} ` +
          "Your current design has not been touched.",
      };
    }
  }

  // Unreachable: both branches above return on attempt 2.
  return { ok: false, attempts: 2, transcript, usage, problem: "Could not generate a design." };
}

interface ReviewInputs {
  description: string;
  system: string;
  source: string;
  assumptions: string;
  renderViews?: ScriptViews;
  tryScript: ScriptTrial;
  fetchImpl: typeof fetch;
  usage: TokenUsage[];
  transcript: AttemptRecord[];
  attempt: number;
}

/**
 * Show Claude what it built, and give it one chance to correct it.
 *
 * **One round, and never more.** A model asked repeatedly whether something
 * could be better will always say yes, and a part that was right after the
 * first look would drift away under a second. So: render, ask, accept either
 * the verdict or one revision, stop.
 *
 * Every way this can go wrong leaves the *original* script in place, because
 * the original is known to build and a revision is not:
 *
 *  - nothing to render with, or nothing rendered — skipped, and said so;
 *  - the request fails — the original stands;
 *  - the reply says it looks right — the original stands, which is the point;
 *  - a revision comes back that does not build — the original stands, and the
 *    critique is kept, because "the ears are too round" is worth reading even
 *    when the fix was not usable.
 */
async function reviewLook(inputs: ReviewInputs): Promise<{
  source: string;
  assumptions: string;
  review: ReviewOutcome;
}> {
  const { description, system, source, assumptions, renderViews, tryScript, fetchImpl } = inputs;
  const unchanged = (review: ReviewOutcome) => ({ source, assumptions, review });

  if (!renderViews) {
    return unchanged({ verdict: "not-run", why: "this page cannot render the part" });
  }

  const images = await renderViews(source);
  if (images.length === 0) {
    return unchanged({ verdict: "not-run", why: "the part could not be rendered" });
  }

  const reply = await askOnce({ description, system, images, priorScript: source }, fetchImpl);
  if (!reply.ok) {
    return unchanged({ verdict: "not-run", why: reply.problem });
  }
  if (reply.usage) inputs.usage.push(reply.usage);

  const next = inputs.attempt + 1;
  if (reply.text.trim().toUpperCase().startsWith(LOOKS_RIGHT)) {
    inputs.transcript.push({ attempt: next, raw: reply.text });
    return unchanged({ verdict: "looks-right" });
  }

  const revision = readScriptAnswer(reply.text);
  if (!revision.ok) {
    // It had something to say but sent no script.
    inputs.transcript.push({ attempt: next, raw: reply.text, problem: revision.problem });
    return unchanged({
      verdict: "not-run",
      why: "Claude reviewed it but sent no corrected script",
    });
  }

  const critique = revision.answer.assumptions.trim();
  const sourceProblem = checkSource(revision.answer.source);
  const trial =
    sourceProblem === null
      ? await tryScript(revision.answer.source)
      : { ok: false as const, problem: sourceProblem };

  if (!trial.ok) {
    inputs.transcript.push({
      attempt: next,
      raw: reply.text,
      problem: `The revision did not build: ${trial.problem}`,
    });
    return unchanged({ verdict: "revision-failed", critique, problem: trial.problem });
  }

  inputs.transcript.push({ attempt: next, raw: reply.text });
  return {
    source: revision.answer.source,
    // Both halves are worth keeping: what it assumed first, and what it then
    // saw wrong with its own work.
    assumptions: [assumptions, critique].filter((line) => line !== "").join("\n\n"),
    review: { verdict: "revised", critique },
  };
}
