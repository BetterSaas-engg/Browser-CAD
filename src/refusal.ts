/**
 * The difference between "this cannot be built" and "something broke".
 *
 * Both used to arrive at the page the same way, as a thrown `Error` that the
 * worker flattened and `main.ts` showed under the heading **Kernel error**. So
 * typing a character the chosen font has no glyph for — an ordinary mistake,
 * with a message that says exactly what to do about it — read as though
 * OpenCascade had fallen over. Fail fast and visibly is the rule (CLAUDE.md);
 * it does not say to call every refusal a crash.
 *
 * A {@link DesignRefusal} means: the app understood the design perfectly well
 * and will not build it. The user can fix it by changing the design. Nothing is
 * wrong with the app, nothing is wrong with the kernel, and there is no stack
 * worth reading. Everything else — an OpenCascade exception, a failed WASM load,
 * a bug of ours — stays a plain `Error` and is still reported as a failure, with
 * its stack, because those are ours to fix.
 *
 * The distinction is drawn in the worker, before the error crosses
 * `postMessage`, because `instanceof` does not survive the trip.
 */
export class DesignRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DesignRefusal";
  }
}

/**
 * Refuse to build something, saying why.
 *
 * Returns `never`, so the compiler knows the code after it is unreachable —
 * which is what lets a refusal sit where a `throw` used to without the
 * surrounding function needing an early return.
 *
 * The message is shown to the user as prose, on its own. It should name what is
 * wrong and, where there is one, the fix.
 */
export function refuse(message: string): never {
  throw new DesignRefusal(message);
}

/** Whether a thrown value is a refusal rather than a failure. */
export function isRefusal(error: unknown): error is DesignRefusal {
  return error instanceof DesignRefusal;
}
