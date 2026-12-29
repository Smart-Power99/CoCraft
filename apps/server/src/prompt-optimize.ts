/* Adapted from yetone/alma 975c362 electron/prompt-optimize.ts
MIT License

Copyright (c) 2025-2026 yetone

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
export const PROMPT_OPTIMIZE_MAX_CHARS = 24_000;
export const PROMPT_OPTIMIZE_TIMEOUT_MS = 45_000;
export const PROMPT_OPTIMIZE_BASE_INSTRUCTIONS = `You are a prompt optimizer. Rewrite the user's draft prompt to make it clearer, better structured, more specific, and easier for an AI assistant to execute accurately, while faithfully preserving the user's original intent, requirements, and constraints.

Rules:
- Always output in the EXACT SAME LANGUAGE as the user's input (Chinese in → Chinese out, English in → English out; preserve mixed-language phrasing where natural).
- Preserve ALL special tokens, references, commands, code, and identifiers VERBATIM — never alter, translate, drop, or escape:
  - CoCraft inline references: @【agent】, <attachment>, <session-file>
  - Mentions and skills: @file, @path, @agent, $skill
  - Slash commands: /command and their arguments
  - File paths, URLs, code blocks, inline code, error messages, variable and symbol names
- Do NOT answer, fulfill, or converse with the prompt — only rewrite the prompt itself.
- Keep concise prompts concise: match the scope of the original draft and do NOT bloat a simple one-sentence question into a long essay.
- Add structure (bullet points, numbered steps, expected output format, or clarifying constraints) only when it genuinely improves clarity.
- Output ONLY the optimized prompt text — no preamble ("Sure, here is..."), no meta-commentary, no wrapping quotes, and no outer markdown code fence unless the original prompt itself starts with one.`;

const OUTER_FENCE_OPEN = /^```(?:markdown|md|text|txt|prompt)?[ \t]*\r?\n/i;
const OUTER_FENCE_CLOSE = /\r?\n```[ \t]*$/;
const INNER_FENCE_LINE = /(?:^|\r?\n)```/;

/** Cleans model output into field text: strips unwanted outer fence/quotes, falls back to original if empty. */
export function promptOptimizeOutput(answer: string, original: string): string {
  let text = answer.trim();
  const origTrimmed = original.trim();

  // Only unwrap an outer markdown code fence when the original prompt did not
  // start with a fence AND the inner body has no fence markers (so prompts
  // containing multiple code blocks are never corrupted).
  if (!origTrimmed.startsWith("```")) {
    const openMatch = OUTER_FENCE_OPEN.exec(text);
    const closeMatch = OUTER_FENCE_CLOSE.exec(text);
    if (openMatch && closeMatch && openMatch[0].length <= closeMatch.index) {
      const inner = text.slice(openMatch[0].length, closeMatch.index);
      if (!INNER_FENCE_LINE.test(inner)) {
        text = inner.trim();
      }
    }
  }

  for (const [open, close] of [
    ['"', '"'],
    ["“", "”"],
    ["「", "」"],
    ["'", "'"],
  ] as const) {
    if (
      text.length >= 2 &&
      text.startsWith(open) &&
      text.endsWith(close) &&
      !origTrimmed.startsWith(open)
    ) {
      const inner = text.slice(open.length, text.length - close.length);
      if (!inner.includes(close)) {
        text = inner.trim();
      }
    }
  }

  return text || original;
}
