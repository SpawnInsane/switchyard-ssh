import type { KeywordRule } from "./highlight";

/**
 * Reads a keyword-list `.ini` profile into a Switchyard keyword set.
 *
 * The file is an INI profile: `D:"Match Case"` and `D:"Regex Line Mode"` are
 * dwords, `S:"List Name"` is the display name, and `Z:"Keyword List V3"`
 * carries a hex record count followed by that many comma-separated records.
 * Each record is `"pattern",colour,flags,mask`; the colour is a Win32
 * COLORREF (`0x00BBGGRR`), bit 0 of `flags` marks a regular expression, and
 * bits 1-4 of `flags`, when set in `mask`, turn bold, reverse video,
 * underline, and blink on for that keyword. Older V2 lists omit the mask.
 *
 * Records that this app cannot render (empty, longer than the format's
 * 2048-character limit, or not a valid JavaScript regular expression) are
 * skipped and counted so the caller can report them.
 */

/** The profile format rejects keywords longer than 0x801 characters. */
const patternLimit = 2048;
const recordLimit = 500;
const fileLimit = 1024 * 1024;

export interface KeywordIniList {
  name: string;
  matchCase: boolean;
  regexLineMode: boolean;
  rules: KeywordRule[];
  skipped: number;
}

function clean(value: string) {
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
}

function clamp(value: string, limit: number) {
  const characters = [...value];
  return characters.length > limit ? characters.slice(0, limit).join("") : value;
}

/** Win32 COLORREF stores blue in the high byte and red in the low byte. */
export function colorRefToHex(value: number) {
  const red = value & 0xff;
  const green = (value >>> 8) & 0xff;
  const blue = (value >>> 16) & 0xff;
  return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

/** The profile's regex dialect accepts `(?#comment)` groups; JavaScript does not. */
export function stripRegexComments(pattern: string) {
  return pattern.replace(/\(\?#[^)]*\)/g, "");
}

function hexValue(token: string) {
  return /^[0-9a-f]{1,8}$/i.test(token) ? Number.parseInt(token, 16) : Number.NaN;
}

/**
 * Split `"pattern",a,b,c` into its fields. The quoted pattern may contain
 * commas, doubled quotes, and backslash escapes, so it cannot be split on
 * commas directly.
 */
export function splitKeywordRecord(line: string): string[] | null {
  const start = line.indexOf("\"");
  if (start < 0) return null;
  let pattern = "";
  let index = start + 1;
  let closed = false;
  while (index < line.length) {
    const character = line[index];
    if (character === "\\" && index + 1 < line.length) {
      const next = line[index + 1];
      if (next === "\"") pattern += "\"";
      else pattern += character + next;
      index += 2;
      continue;
    }
    if (character === "\"") {
      if (line[index + 1] === "\"") {
        pattern += "\"";
        index += 2;
        continue;
      }
      index += 1;
      closed = true;
      break;
    }
    pattern += character;
    index += 1;
  }
  if (!closed) return null;
  const rest = line.slice(index).split(",").map((token) => token.trim());
  if (rest[0] === "") rest.shift();
  if (!rest.length) return null;
  return [pattern, ...rest];
}

function numericFields(fields: string[], expected: number) {
  if (fields.length < expected) return null;
  const values = fields.slice(0, expected).map(hexValue);
  return values.every(Number.isFinite) ? values : null;
}

function ruleFromRecord(pattern: string, color: number, flags: number, mask: number | null, matchCase: boolean, regexLineMode: boolean, skipped: { count: number }): KeywordRule | null {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > patternLimit) {
    skipped.count += 1;
    return null;
  }
  const regex = regexLineMode || (flags & 1) !== 0;
  const source = regex ? stripRegexComments(trimmed) : trimmed;
  if (!source) {
    skipped.count += 1;
    return null;
  }
  if (regex) {
    try {
      new RegExp(source);
    } catch {
      skipped.count += 1;
      return null;
    }
  }
  return {
    pattern: source,
    color: colorRefToHex(color),
    bold: mask !== null && (mask & 2) !== 0 && (flags & 2) !== 0,
    reverse: mask !== null && (mask & 4) !== 0 && (flags & 4) !== 0,
    underline: mask !== null && (mask & 8) !== 0 && (flags & 8) !== 0,
    blink: mask !== null && (mask & 16) !== 0 && (flags & 16) !== 0,
    caseSensitive: matchCase,
    regex,
  };
}

export function parseKeywordIni(text: string, fileName = ""): KeywordIniList {
  if (text.length > fileLimit) throw new Error("Choose a keyword list .ini file under 1 MB.");
  const source = text.replace(/^\uFEFF/, "");
  const lines = source.split(/\r?\n/);
  let name = clamp(clean(fileName.replace(/^.*[\\/]/, "").replace(/\.ini$/i, "")), 60);
  let matchCase = false;
  let regexLineMode = false;
  let version = 3;
  let recordStart = -1;
  let recordCount = 0;

  for (const [index, line] of lines.entries()) {
    const match = /^([A-Za-z]):"([^"]+)"=(.*)$/.exec(line);
    if (!match) continue;
    const [, type, key, raw] = match;
    const value = raw.trim();
    if (type === "S" && key === "List Name") {
      const label = clamp(clean(value), 60);
      if (label) name = label;
      continue;
    }
    if (type === "D" || type === "B") {
      const parsed = hexValue(value);
      if (!Number.isFinite(parsed)) continue;
      if (key === "Match Case") matchCase = parsed !== 0;
      else if (key === "Regex Line Mode") regexLineMode = parsed !== 0;
      continue;
    }
    if (type === "Z" && (key === "Keyword List V3" || key === "Keyword List V2" || key === "Keyword List")) {
      if (recordStart >= 0 && version === 3) continue;
      const parsed = hexValue(value);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > recordLimit) {
        throw new Error(`This keyword file declares ${parsed} records; import at most ${recordLimit}.`);
      }
      version = key === "Keyword List V3" ? 3 : 2;
      recordStart = index + 1;
      recordCount = parsed;
      if (version === 3) break;
    }
  }

  if (recordStart < 0) throw new Error("Choose a keyword list .ini file.");
  if (!recordCount) throw new Error("This keyword file has no keywords.");
  if (!name) name = "Imported keywords";

  const rules: KeywordRule[] = [];
  const skipped = { count: 0 };
  let consumed = 0;
  for (let index = recordStart; index < lines.length && consumed < recordCount; index += 1) {
    const raw = lines[index].trim();
    if (!raw) continue;
    // Once the announced records are consumed, ignore trailing keys.
    if (!raw.startsWith("\"") && !lines[index].startsWith(" ")) break;
    const fields = splitKeywordRecord(lines[index]);
    if (!fields) {
      skipped.count += 1;
      consumed += 1;
      continue;
    }
    consumed += 1;
    const numbers = numericFields(fields.slice(1), version === 3 ? 3 : 2);
    if (!numbers || !Number.isFinite(numbers[0])) {
      skipped.count += 1;
      continue;
    }
    const [color, flags, mask] = numbers;
    const rule = ruleFromRecord(fields[0], color, flags, version === 3 ? mask : null, matchCase, regexLineMode, skipped);
    if (rule) rules.push(rule);
  }

  if (!rules.length) throw new Error("This keyword file has no usable keywords for this app.");
  return { name, matchCase, regexLineMode, rules, skipped: skipped.count };
}
