/**
 * Streaming keyword highlighting.
 *
 * Incoming terminal bytes are split into escape sequences and printable text.
 * Only printable runs are matched against keyword rules, so escapes are never
 * corrupted and split sequences across chunks are preserved byte-for-byte.
 */

export interface KeywordRule {
  pattern: string;
  /** CSS hex colour, e.g. `#ffcc00`. */
  color: string;
  bold: boolean;
  caseSensitive: boolean;
}

export interface KeywordSet {
  id: string;
  name: string;
  enabled: boolean;
  rules: KeywordRule[];
}

const ESC = 0x1b;
const RESET = "\u001b[22;39m";

type State = "data" | "esc" | "csi" | "string" | "stringEsc";

function sgr(rule: KeywordRule): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(rule.color.trim());
  const weight = rule.bold ? "1;" : "";
  if (!match) return `\u001b[${weight}33m`;
  const value = Number.parseInt(match[1], 16);
  return `\u001b[${weight}38;2;${(value >> 16) & 0xff};${(value >> 8) & 0xff};${value & 0xff}m`;
}

export function highlightText(input: string, rules: KeywordRule[]): string {
  const usable = rules.filter((rule) => rule.pattern.length > 0 && rule.pattern.length <= 200);
  if (!usable.length) return input;
  const lower = input.toLowerCase();
  let index = 0;
  let output = "";
  while (index < input.length) {
    let best: { index: number; length: number; markup: string } | null = null;
    for (const rule of usable) {
      const needle = rule.caseSensitive ? rule.pattern : rule.pattern.toLowerCase();
      const found = (rule.caseSensitive ? input : lower).indexOf(needle, index);
      if (found < 0) continue;
      if (!best || found < best.index || (found === best.index && needle.length > best.length)) {
        best = { index: found, length: needle.length, markup: sgr(rule) };
      }
    }
    if (!best) {
      output += input.slice(index);
      break;
    }
    output += input.slice(index, best.index) + best.markup
      + input.slice(best.index, best.index + best.length) + RESET;
    index = best.index + best.length;
  }
  return output;
}

/** Number of trailing bytes that form an incomplete UTF-8 sequence. */
function incompleteTail(bytes: number[]): number {
  let index = bytes.length - 1;
  let continuations = 0;
  while (index >= 0 && (bytes[index] & 0xc0) === 0x80 && continuations < 3) {
    continuations += 1;
    index -= 1;
  }
  if (index < 0) return continuations;
  const lead = bytes[index];
  const needed = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 0;
  if (needed === 0) return 0;
  return needed > continuations + 1 ? continuations + 1 : 0;
}

export interface Highlighter {
  feed(chunk: Uint8Array): Uint8Array;
}

/**
 * Create a stateful highlighter. Rules are read on every flush so enabling a
 * keyword set takes effect without recreating the session.
 */
export function createHighlighter(rules: () => KeywordRule[]): Highlighter {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let state: State = "data";
  let text: number[] = [];

  function flush(output: number[]) {
    if (!text.length) return;
    const keep = incompleteTail(text);
    const ready = keep ? text.slice(0, text.length - keep) : text;
    text = keep ? text.slice(text.length - keep) : [];
    if (!ready.length) return;
    const decoded = decoder.decode(Uint8Array.from(ready));
    const highlighted = highlightText(decoded, rules());
    for (const byte of encoder.encode(highlighted)) output.push(byte);
  }

  return {
    feed(chunk: Uint8Array): Uint8Array {
      const output: number[] = [];
      for (const byte of chunk) {
        switch (state) {
          case "data":
            if (byte === ESC) {
              flush(output);
              state = "esc";
              output.push(byte);
            } else if (byte < 0x20 || byte === 0x7f) {
              flush(output);
              output.push(byte);
            } else {
              text.push(byte);
            }
            break;
          case "esc":
            output.push(byte);
            if (byte === 0x5b) state = "csi";
            else if (byte === 0x5d || byte === 0x50 || byte === 0x58 || byte === 0x5e || byte === 0x5f) {
              state = "string";
            } else if (byte >= 0x20 && byte <= 0x2f) {
              state = "esc";
            } else {
              state = "data";
            }
            break;
          case "csi":
            output.push(byte);
            if (byte >= 0x40 && byte <= 0x7e) state = "data";
            break;
          case "string":
            output.push(byte);
            if (byte === 0x07) state = "data";
            else if (byte === ESC) state = "stringEsc";
            break;
          case "stringEsc":
            output.push(byte);
            if (byte === 0x5c) state = "data";
            else if (byte !== ESC) state = "string";
            break;
        }
      }
      flush(output);
      return Uint8Array.from(output);
    },
  };
}

export function emptyKeywordSet(name: string): KeywordSet {
  return { id: crypto.randomUUID(), name, enabled: true, rules: [] };
}
