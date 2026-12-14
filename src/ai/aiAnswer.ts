/**
 * Reading the model's reply, without trusting any of it.
 *
 * The reply used to be a JSON design, and before that a JSON design constrained
 * by a generated schema — both attempts at the schema failed against the real
 * API (D66), and the design itself is now a script (D74). So what comes back is
 * a fenced block of JavaScript with whatever the model wanted to say around it.
 *
 * A fence rather than JSON, which is the one deliberate choice here. A script is
 * multi-line code full of quotes and braces, and asking a model to escape all of
 * that inside a JSON string is asking for the failure mode where the geometry is
 * right and the backslashes are wrong. Markdown fences are what models produce
 * for code without being asked, so the format that needs no effort is the one
 * least likely to be got wrong.
 *
 * Pure: a string in, a script and a note out. No DOM, no kernel.
 */

/** What a valid answer parses into, before anything has tried to run it. */
export interface AiScriptAnswer {
  /** The script, exactly as it will be run. */
  source: string;
  /** What the model decided for the user, in prose. */
  assumptions: string;
}

/**
 * A fenced code block, and whatever prose sat outside it.
 *
 * Deliberately tolerant about the fence: with or without a language tag, with
 * or without trailing text. Spending the one retry on a stray "Here you go:"
 * would be absurd — D66's conclusion about the JSON reader, and it applies here
 * for the same reason.
 */
const FENCE = /```(?:js|javascript|JS|JavaScript)?[ \t]*\r?\n([\s\S]*?)```/;

export function readScriptAnswer(
  text: string,
): { ok: true; answer: AiScriptAnswer } | { ok: false; problem: string } {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { ok: false, problem: "The reply was empty." };
  }

  const fenced = FENCE.exec(trimmed);
  if (fenced) {
    const source = fenced[1].trim();
    if (source === "") {
      return { ok: false, problem: "The code block in the reply was empty." };
    }
    // Everything outside the fence is what the model had to say about it.
    const assumptions = (trimmed.slice(0, fenced.index) + trimmed.slice(fenced.index + fenced[0].length))
      .replace(/```/g, "")
      .trim();
    return { ok: true, answer: { source, assumptions } };
  }

  /*
   * No fence. Accepted only when the whole reply is plainly the script itself —
   * it has to return something, which every valid script does and no prose ever
   * does. The alternative is refusing a perfectly good script over punctuation.
   */
  if (/(^|\n)\s*return\s/.test(trimmed)) {
    return { ok: true, answer: { source: trimmed, assumptions: "" } };
  }

  return {
    ok: false,
    problem:
      "The reply contained no script. Put the script in a ```js code block, and keep any " +
      "explanation outside it.",
  };
}
