import { describe, expect, it } from "vitest";
import { createHighlighter, highlightText, type KeywordRule } from "./highlight";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const decode = (bytes: Uint8Array) => decoder.decode(bytes);

const errorRule: KeywordRule = { pattern: "ERROR", color: "#ff0000", bold: true, caseSensitive: false };
const warnRule: KeywordRule = { pattern: "warning", color: "#ffcc00", bold: false, caseSensitive: false };

describe("highlightText", () => {
  it("returns text unchanged when there are no rules", () => {
    expect(highlightText("show version", [])).toBe("show version");
    expect(highlightText("show version", [{ ...errorRule, pattern: "" }])).toBe("show version");
  });

  it("wraps matches and restores the default pen", () => {
    expect(highlightText("an ERROR happened", [errorRule])).toBe(
      "an \u001b[1;38;2;255;0;0mERROR\u001b[22;24;25;27;39m happened",
    );
  });

  it("combines reverse video, underline, and blink with the colour", () => {
    const output = highlightText("ERROR", [{
      ...errorRule, bold: false, reverse: true, underline: true, blink: true,
    }]);
    expect(output).toBe("\u001b[4;5;7;38;2;255;0;0mERROR\u001b[22;24;25;27;39m");
  });

  it("matches case-insensitively unless the rule asks otherwise", () => {
    expect(highlightText("warning: fan", [warnRule])).toContain("\u001b[38;2;255;204;0mwarning");
    expect(highlightText("Warning: fan", [{ ...warnRule, caseSensitive: true }])).toBe("Warning: fan");
  });

  it("prefers the longest match at the same position", () => {
    const rules = [
      { pattern: "ERR", color: "#111111", bold: false, caseSensitive: true },
      { pattern: "ERROR", color: "#222222", bold: false, caseSensitive: true },
    ];
    const output = highlightText("ERROR", rules);
    expect(output).toContain("38;2;34;34;34");
    expect(output).toContain("ERROR");
  });

  it("falls back to a readable colour for malformed colours", () => {
    expect(highlightText("x", [{ ...errorRule, pattern: "x", color: "not-a-colour" }])).toContain("\u001b[1;33m");
  });

  it("matches regular expressions when a rule asks for them", () => {
    const rule: KeywordRule = { pattern: "ERR\\d+", color: "#00ff00", bold: false, caseSensitive: false, regex: true };
    const output = highlightText("got ERR42 and err7", [rule]);
    expect(output).toContain("38;2;0;255;0mERR42");
    expect(output).toContain("38;2;0;255;0merr7");
  });

  it("does not loop on a zero-length regular expression match", () => {
    const rule: KeywordRule = { pattern: "^", color: "#00ff00", bold: false, caseSensitive: true, regex: true };
    expect(highlightText("plain", [rule])).toBe("plain");
  });

  it("skips regular expressions the browser cannot compile", () => {
    const rule: KeywordRule = { pattern: "(", color: "#00ff00", bold: false, caseSensitive: true, regex: true };
    expect(highlightText("plain", [rule])).toBe("plain");
  });
});

describe("createHighlighter", () => {
  it("streams plain text through unchanged without rules", () => {
    const highlighter = createHighlighter(() => []);
    expect(decode(highlighter.feed(encoder.encode("hello\r\nthere")))).toBe("hello\r\nthere");
  });

  it("keeps escape sequences intact while highlighting printable runs", () => {
    const highlighter = createHighlighter(() => [errorRule]);
    const output = decode(highlighter.feed(encoder.encode("\u001b[32mERROR\u001b[0m\r\n")));
    expect(output.startsWith("\u001b[32m")).toBe(true);
    expect(output).toContain("38;2;255;0;0mERROR");
    expect(output).toContain("\u001b[0m");
  });

  it("reassembles an escape sequence split across chunks", () => {
    const highlighter = createHighlighter(() => [errorRule]);
    expect(decode(highlighter.feed(encoder.encode("\u001b[3")))).toBe("\u001b[3");
    const rest = decode(highlighter.feed(encoder.encode("1mERROR")));
    expect(rest).toContain("1m");
    expect(rest).toContain("ERROR");
  });

  it("does not split a multibyte character across chunks", () => {
    const highlighter = createHighlighter(() => []);
    const bytes = encoder.encode("é");
    const first = highlighter.feed(bytes.subarray(0, 1));
    const second = highlighter.feed(bytes.subarray(1));
    expect(decode(first)).toBe("");
    expect(decode(second)).toBe("é");
  });

  it("highlights only the printable parts of a mixed stream", () => {
    const highlighter = createHighlighter(() => [errorRule]);
    const output = decode(highlighter.feed(encoder.encode("a\u001b]0;ERROR\u0007ERROR")));
    expect(output).toContain("\u001b]0;ERROR\u0007");
    expect(output.indexOf("38;2;255;0;0m")).toBeGreaterThan(output.indexOf("\u0007"));
  });

  it("reads rules on every flush so toggling a set takes effect", () => {
    let rules: KeywordRule[] = [];
    const highlighter = createHighlighter(() => rules);
    expect(decode(highlighter.feed(encoder.encode("ERROR\n")))).toBe("ERROR\n");
    rules = [errorRule];
    expect(decode(highlighter.feed(encoder.encode("ERROR\n")))).toContain("38;2;255;0;0mERROR");
  });
});
