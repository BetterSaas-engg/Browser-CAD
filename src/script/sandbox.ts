/**
 * Running code we did not write.
 *
 * From M2 a design can be a script, and the script may have been written by
 * Claude from a sentence the user typed, or come in a design file from someone
 * else. It runs in the kernel worker, because that is where the geometry is.
 *
 * **This module makes no claim to be an airtight JavaScript sandbox.** Nobody
 * should believe one written in an afternoon, and the honest way to think about
 * it is the other way round: assume the script can execute whatever JavaScript
 * it likes inside the worker, and make sure there is nothing there worth
 * reaching. That is what {@link harden} does — it removes the *capabilities*
 * from the worker's realm rather than trying to police the code.
 *
 * What a script cannot do after hardening, because the ability is gone from the
 * realm and not merely hidden from the script:
 *
 *  - **Reach the network.** No `fetch`, `XMLHttpRequest`, `WebSocket`,
 *    `EventSource`, `importScripts`, or `navigator.sendBeacon`. This is the one
 *    that matters most: the dev server next door holds an API key, and an open
 *    proxy to a paid API is the only thing here anyone would want.
 *  - **Store anything.** No `indexedDB`, no `caches`.
 *  - **Talk to the page.** `postMessage` is captured by the worker before
 *    hardening and then removed, so a script cannot forge a result, a catalogue
 *    or an STL — all of which the page trusts.
 *  - **Start anything.** No `Worker`, `SharedWorker`, or `BroadcastChannel`.
 *  - **Call `eval`.** Removed. `Function` could not be: the kernel itself needs
 *    it, which `hardening.integration.test.ts` proved — see the note beside
 *    {@link REMOVED_GLOBALS}.
 *  - **Poison later builds.** The built-in prototypes are frozen, so a script
 *    cannot leave `Array.prototype.map` rewritten for the next one.
 *
 * What it cannot prevent, stated plainly:
 *
 *  - **A script that never finishes.** JavaScript has no way to interrupt
 *    itself. The answer is outside this module: the page watches the clock and
 *    terminates the worker (D70).
 *  - **A script that exhausts memory.** Same answer.
 *  - **`import()`**, which is syntax and cannot be deleted. It is the one
 *    remaining way out of a hardened realm, so it is refused in the source
 *    (see {@link checkSource}) — and unlike a global, the token `import`
 *    cannot be assembled at runtime.
 */

/**
 * The real `Function`, captured at module load — before {@link harden} removes
 * it from the realm. This is how a script gets compiled at all.
 *
 * It must be captured here rather than looked up later, which is the whole
 * reason hardening can remove the global at all.
 */
const RawFunction = Function;

/**
 * Globals removed from the realm.
 *
 * Several of these do not exist in a Web Worker in the first place; they are
 * listed so the set reads as "everything of this kind" rather than "everything
 * of this kind that happened to exist when this was written", and so a browser
 * that grows one is covered.
 */
export const REMOVED_GLOBALS = [
  // Network.
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "importScripts",
  "Request",
  "Response",
  // Storage.
  "indexedDB",
  "caches",
  "localStorage",
  "sessionStorage",
  // Other threads, and the channel to the page.
  "Worker",
  "SharedWorker",
  "ServiceWorker",
  "BroadcastChannel",
  "MessageChannel",
  "postMessage",
  "addEventListener",
  // Code from strings. `eval` goes; `Function` cannot — see below.
  "eval",
] as const;

/**
 * Why `Function` is **not** on that list, which is the most important comment
 * in this file.
 *
 * It was, and removing it broke the kernel. replicad's OpenCascade build calls
 * the global `Function` at *runtime* — not just while loading — to build the
 * bridging constructors for every OCC class it hands back, so with the global
 * gone `new gp_Vec(…)` fails with `ReferenceError: Function is not defined`.
 * Found by `hardening.integration.test.ts`, which exists for exactly this
 * question; five of its six geometry tests failed instantly.
 *
 * It was never much of a wall in any case: `Object.constructor` *is* the
 * `Function` constructor, and nothing short of a separate realm takes that away.
 * Removing the global would have stopped a careless script, not a hostile one.
 *
 * What follows from it, stated plainly rather than glossed: a hostile script can
 * reach the `Function` constructor, and therefore can write `import(…)` without
 * the token ever appearing in its own source, which is the one thing
 * {@link checkSource} is there to stop. So `import()` of a remote URL is the
 * residual hole in this design — it can both load remote code and carry data out
 * in a URL. What that is worth to an attacker is small: the worker holds no
 * secret, the API key is in the dev server and unreachable from here, and the
 * only data to take is the design the user is looking at. Closing it properly
 * needs a `script-src 'self'` Content-Security-Policy on the worker's own
 * response, which the dev server could set and a static host would have to be
 * configured to. Worth doing before this is ever hosted for anyone else; not
 * worth breaking the dev server for today. See D69.
 */

/**
 * Prototypes frozen so a script cannot leave the realm altered behind it.
 *
 * Gathered at module load, not when hardening runs: by then `Function` has been
 * removed from the realm, and reading `Function.prototype` would be a
 * `ReferenceError`. The objects themselves are what matter, and they do not
 * change — only the global bindings that name them go away.
 */
const FROZEN_PROTOTYPES: object[] = [
  Object.prototype,
  Array.prototype,
  RawFunction.prototype,
  String.prototype,
  Number.prototype,
  Boolean.prototype,
  Map.prototype,
  Set.prototype,
  Promise.prototype,
  RegExp.prototype,
  Date.prototype,
  Error.prototype,
];

export interface HardenReport {
  /** Capabilities that were present and are now gone. */
  removed: string[];
  /** Capabilities this realm never had. Nothing to do, worth knowing. */
  absent: string[];
  /**
   * Capabilities that would not go. Always a problem: it means the realm still
   * holds something a script could use, and the caller should say so loudly
   * rather than carry on as though it were sealed.
   */
  retained: string[];
}

/** Whether a global still resolves to something after being removed. */
function stillThere(scope: Record<string, unknown>, name: string): boolean {
  try {
    return scope[name] !== undefined;
  } catch {
    // A getter that throws counts as gone for our purposes: a script cannot use
    // what it cannot read.
    return false;
  }
}

/**
 * Take the dangerous capabilities away from a realm, permanently.
 *
 * Called once in the worker, **after** the kernel and the fonts have loaded —
 * they are the only things here that legitimately need the network, and they
 * need it exactly once. From then on nothing in the worker has any business
 * fetching anything, so the ability can go.
 *
 * The scope is a parameter rather than `globalThis` so tests can drive it
 * against a stand-in. One test does harden the real realm, deliberately, to
 * check that OpenCascade still works afterwards — which is the only way to know.
 */
export function harden(scope: Record<string, unknown>): HardenReport {
  const report: HardenReport = { removed: [], absent: [], retained: [] };

  for (const name of REMOVED_GLOBALS) {
    if (!(name in scope) && scope[name] === undefined) {
      report.absent.push(name);
      continue;
    }

    try {
      delete scope[name];
    } catch {
      // Non-configurable. Fall through to the assignment below, which at least
      // breaks the property for anything that reads it.
    }
    if (stillThere(scope, name)) {
      try {
        Object.defineProperty(scope, name, { value: undefined, configurable: true });
      } catch {
        /* Nothing further to try; reported as retained below. */
      }
    }

    (stillThere(scope, name) ? report.retained : report.removed).push(name);
  }

  // `navigator` survives — replicad's OpenCascade build reads it — but the one
  // method on it that reaches the network does not.
  const navigator = scope.navigator as { sendBeacon?: unknown } | undefined;
  if (navigator && typeof navigator === "object" && "sendBeacon" in navigator) {
    try {
      delete navigator.sendBeacon;
      report.removed.push("navigator.sendBeacon");
    } catch {
      report.retained.push("navigator.sendBeacon");
    }
  }

  for (const prototype of FROZEN_PROTOTYPES) {
    try {
      Object.freeze(prototype);
    } catch {
      /* Already frozen, or refused. Neither is worth failing a build over. */
    }
  }

  return report;
}

/**
 * Longest script accepted.
 *
 * A part is tens of lines. This is generous enough for something elaborate and
 * small enough that a runaway generation is refused before it is compiled.
 */
export const MAX_SCRIPT_CHARACTERS = 20_000;

/**
 * What a script may not contain.
 *
 * A short list on purpose. A source scan is weak against anything that can be
 * assembled at runtime — `self["fe" + "tch"]` defeats any spelling of a
 * blocklist — which is why hardening does the real work and this covers only
 * the one thing hardening cannot: `import`, a keyword that has to appear
 * literally in the source to do anything.
 *
 * `require` is here for a different reason: it would not work in a browser
 * anyway, and refusing it with an explanation is friendlier than the
 * `ReferenceError` a model that reached for Node would otherwise get.
 */
const FORBIDDEN = [
  {
    pattern: /\bimport\b/,
    why: "A script may not import anything — everything it can use is already in scope.",
  },
  {
    pattern: /\brequire\s*\(/,
    why: "A script may not require anything — this runs in a browser, and everything it can use is already in scope.",
  },
] as const;

/** Why a script was refused before it ran, or null when it may run. */
export function checkSource(source: string): string | null {
  if (source.trim() === "") return "The script is empty. Write something that returns a shape.";
  if (source.length > MAX_SCRIPT_CHARACTERS) {
    return (
      `The script is ${source.length.toLocaleString()} characters; ` +
      `the limit is ${MAX_SCRIPT_CHARACTERS.toLocaleString()}.`
    );
  }
  for (const { pattern, why } of FORBIDDEN) {
    if (pattern.test(source)) return why;
  }
  return null;
}

/**
 * Names shadowed inside a script, as parameters bound to `undefined`.
 *
 * Belt and braces over {@link harden}: even in a realm that was never hardened —
 * a test, or some future caller — these identifiers resolve to `undefined`
 * inside the script rather than to the real thing.
 *
 * `eval` cannot be among them: strict mode forbids binding that name, which is
 * why hardening removes it from the realm instead.
 */
export const SHADOWED = [
  "self",
  "globalThis",
  "window",
  "global",
  "process",
  "fetch",
  "XMLHttpRequest",
  "importScripts",
  "postMessage",
  "Worker",
  "Function",
  "indexedDB",
  "caches",
  "navigator",
  "document",
  "location",
] as const;

/**
 * Compile a script into a function of its API.
 *
 * The script's body runs in strict mode — so a stray `x = 1` is an error rather
 * than a new global — with the API's members and the shadowed names as
 * parameters. It must `return` its shape; there is no implicit last expression,
 * because `new Function` has no such notion and inventing one would mean
 * parsing.
 *
 * Throws a plain `Error` on a syntax error, carrying the engine's own message:
 * "Unexpected token" with a line number is more use than anything paraphrased.
 */
export function compileScript(source: string, apiNames: readonly string[]): (...args: unknown[]) => unknown {
  const parameters = [...apiNames, ...SHADOWED];
  // A duplicate parameter name is a syntax error in strict mode, and would be a
  // confusing one to debug from the outside.
  const seen = new Set(parameters);
  if (seen.size !== parameters.length) {
    throw new Error("Internal: the script API and the shadowed names overlap.");
  }
  return new RawFunction(...parameters, `"use strict";\n${source}`) as (...args: unknown[]) => unknown;
}
