/**
 * The word the model says when a part already looks right.
 *
 * In its own module because both halves need it and neither may import the
 * other: the prompt is built in `aiEndpoint.node.ts`, which holds the API key
 * and must never reach the browser (D59), while the decision about what to do
 * with the answer is made in the page. A constant they both import is the only
 * way they cannot disagree about the spelling — and a disagreement here would
 * mean silently replacing a design that was already correct.
 *
 * A sentinel rather than a judgement to interpret, for the same reason: "it
 * looks fine I think" is not something to decide on.
 */
export const LOOKS_RIGHT = "LOOKS RIGHT";
