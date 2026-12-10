import { describe, expect, it } from "vitest";
import { formatRules, parseRules } from "./keyword-highlighting";

describe("keyword set editor", () => {
  it("parses pattern, colour, and style flags", () => {
    const { rules, error } = parseRules("ERROR | #ff0000 | bold reverse case regex");
    expect(error).toBeNull();
    expect(rules).toEqual([{
      pattern: "ERROR",
      color: "#ff0000",
      bold: true,
      reverse: true,
      underline: false,
      blink: false,
      caseSensitive: true,
      regex: true,
    }]);
  });

  it("keeps pipes inside a regular expression", () => {
    const { rules, error } = parseRules("up|down|testing | #00ff00 | regex");
    expect(error).toBeNull();
    expect(rules[0]).toMatchObject({ pattern: "up|down|testing", color: "#00ff00", regex: true });
  });

  it("round-trips every flag through the editor", () => {
    const { rules } = parseRules("WARN | #ffff00 | bold reverse underline blink case regex");
    const text = formatRules(rules);
    expect(text).toBe("WARN | #ffff00 | bold | reverse | underline | blink | case | regex");
    expect(parseRules(text).rules[0]).toEqual(rules[0]);
  });

  it("defaults a colour and reports long patterns", () => {
    expect(parseRules("plain").rules[0].color).toMatch(/^#[0-9a-f]{6}$/);
    expect(parseRules("x".repeat(2049)).error).toMatch(/2048/);
  });
});
