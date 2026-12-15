/**
 * What a generation cost, from the tokens the API actually reported.
 *
 * D63 estimated this by counting characters and dividing by 3.5, and said in
 * the entry that it was a guess — it even noted that adaptive thinking bills as
 * output and was not being counted, so the true figure might be three times the
 * stated one. The endpoint now returns `usage`, so there is no need to guess.
 *
 * Pure arithmetic. No DOM, no network.
 */
import type { TokenUsage } from "./aiTypes";

/**
 * Dollars per million tokens, for the model in `DEFAULT_MODEL`.
 *
 * **Read, not recalled** — the lesson D63 learned the hard way, where a model id
 * remembered from a four-month-old table was simply wrong. Checked against the
 * pricing page on 2026-12-15 for `claude-sonnet-5-5`: $2 in, $10 out.
 *
 * If the model is overridden in `.env.local` this arithmetic is wrong, and
 * knowingly so: a per-model price table would have to be maintained against a
 * list that changes, and showing a figure for the wrong model would be worse
 * than showing one that is right for the default. The label says which model
 * it priced.
 */
export const PRICE_PER_MILLION = { input: 2, output: 10 } as const;

/** Add up several calls' worth of tokens. */
export function totalUsage(usages: readonly TokenUsage[]): TokenUsage {
  return usages.reduce(
    (total, usage) => ({
      inputTokens: total.inputTokens + usage.inputTokens,
      outputTokens: total.outputTokens + usage.outputTokens,
    }),
    { inputTokens: 0, outputTokens: 0 },
  );
}

/** What those tokens cost, in dollars. */
export function dollarsFor(usage: TokenUsage): number {
  return (
    (usage.inputTokens * PRICE_PER_MILLION.input) / 1e6 +
    (usage.outputTokens * PRICE_PER_MILLION.output) / 1e6
  );
}

/**
 * The cost as a line to show someone.
 *
 * Cents below a dollar, because a tenth of a cent rendered as `$0.001` reads as
 * nothing at all — and the point of showing it is that it registers. The token
 * counts come along because they are what the figure is derived from, and
 * because they are the thing to check if the figure ever looks wrong.
 */
export function describeCost(usage: TokenUsage, calls: number): string {
  const dollars = dollarsFor(usage);
  const money = dollars < 1 ? `${(dollars * 100).toFixed(1)}¢` : `$${dollars.toFixed(2)}`;
  const callWord = calls === 1 ? "call" : "calls";
  return (
    `${money} — ${calls} ${callWord}, ` +
    `${usage.inputTokens.toLocaleString()} in / ${usage.outputTokens.toLocaleString()} out`
  );
}
