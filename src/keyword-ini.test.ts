import { describe, expect, it } from "vitest";
import { colorRefToHex, parseKeywordIni, splitKeywordRecord } from "./keyword-ini";

interface ListOptions {
  name?: string;
  matchCase?: number;
  lineMode?: number;
  version?: 2 | 3;
  declared?: number;
}

function keywordFile(records: string[], options: ListOptions = {}) {
  const { name = "Lab words", matchCase = 0, lineMode = 0, version = 3, declared } = options;
  const key = version === 3 ? "Keyword List V3" : "Keyword List V2";
  const count = (declared ?? records.length).toString(16).padStart(8, "0");
  return [
    "\uFEFFD:\"Match Case\"=" + matchCase.toString(16).padStart(8, "0"),
    `D:"Regex Line Mode"=${lineMode.toString(16).padStart(8, "0")}`,
    `S:"List Name"=${name}`,
    `Z:"${key}"=${count}`,
    ...records.map((record) => ` ${record}`),
  ].join("\r\n");
}

// COLORREF 0x00BBGGRR: 0x000000ff is red, 0x0000ffff is yellow.
const red = "000000ff";
const yellow = "0000ffff";

describe("keyword list .ini files", () => {
  it("reads the list name, match case, and COLORREF colours", () => {
    const list = parseKeywordIni(keywordFile([
      `"ERROR",${red},00000001,00000001`,
      `"Embedded-Service-Engine\\d\\/\\d",004241ac,00000001,00000001`,
    ], { matchCase: 1 }));
    expect(list).toMatchObject({ name: "Lab words", matchCase: true, regexLineMode: false, skipped: 0 });
    expect(list.rules).toHaveLength(2);
    expect(list.rules[0]).toMatchObject({ pattern: "ERROR", color: "#ff0000", regex: true, caseSensitive: true });
    expect(list.rules[1].color).toBe("#ac4142");
    expect(list.rules[1].pattern).toBe("Embedded-Service-Engine\\d\\/\\d");
  });

  it("never mistakes a comma inside a quoted keyword for a field separator", () => {
    const fields = splitKeywordRecord(` "a{1,3},b",00ffffff,00000001,00000001`);
    expect(fields).toEqual(["a{1,3},b", "00ffffff", "00000001", "00000001"]);
    const list = parseKeywordIni(keywordFile([` "a{1,3}",${red},00000001,00000001`]));
    expect(list.rules[0].pattern).toBe("a{1,3}");
  });

  it("honours escaped and doubled quotes in a keyword", () => {
    expect(splitKeywordRecord(` "say \\"hi\\"",00ffffff,00000001`)).toEqual(["say \"hi\"", "00ffffff", "00000001"]);
    expect(splitKeywordRecord(` "say ""hi""",00ffffff,00000001`)).toEqual(["say \"hi\"", "00ffffff", "00000001"]);
  });

  it("maps the style mask to bold, reverse video, underline, and blink", () => {
    const list = parseKeywordIni(keywordFile([`"warning",${yellow},0000001f,0000001f`]));
    expect(list.rules[0]).toMatchObject({
      color: "#ffff00",
      bold: true,
      reverse: true,
      underline: true,
      blink: true,
    });
    const plain = parseKeywordIni(keywordFile([`"warning",${yellow},00000001,00000001`]));
    expect(plain.rules[0]).toMatchObject({ bold: false, reverse: false, underline: false, blink: false });
  });

  it("treats Regex Line Mode as making every keyword a regular expression", () => {
    const list = parseKeywordIni(keywordFile([`"(?#errors)(up|down)",${red},0000001e,0000001f`], { lineMode: 1 }));
    expect(list.regexLineMode).toBe(true);
    expect(list.rules[0]).toMatchObject({ regex: true, pattern: "(up|down)" });
  });

  it("falls back to the V2 record shape and the file name", () => {
    const list = parseKeywordIni(keywordFile([`"legacy",${red},00000001`], { version: 2, name: "" }), "C:\\Keywords\\Lab.ini");
    expect(list.name).toBe("Lab");
    expect(list.rules[0]).toMatchObject({ pattern: "legacy", regex: true, color: "#ff0000" });
  });

  it("skips records it cannot render and reports the count", () => {
    const list = parseKeywordIni(keywordFile([
      `"good",${red},00000001,00000001`,
      `"(",${red},00000001,00000001`,
      `"",${red},00000001,00000001`,
    ]));
    expect(list.rules).toHaveLength(1);
    expect(list.skipped).toBe(2);
  });

  it("rejects files without a keyword list or with too many records", () => {
    expect(() => parseKeywordIni("not a keyword list file")).toThrow(/keyword list/i);
    expect(() => parseKeywordIni(`D:"Match Case"=00000000`)).toThrow(/keyword list/i);
    expect(() => parseKeywordIni(keywordFile([], { declared: 501 }))).toThrow(/at most 500/);
  });

  it("converts COLORREF to a CSS colour", () => {
    expect(colorRefToHex(0x000000ff)).toBe("#ff0000");
    expect(colorRefToHex(0x00ff0000)).toBe("#0000ff");
    expect(colorRefToHex(0x0000ffff)).toBe("#ffff00");
  });
});
