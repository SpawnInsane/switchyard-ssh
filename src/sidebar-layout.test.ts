import { describe, expect, it } from "vitest";
import { deviceFolders, folderPaths, orderedEntries, outermostFolders } from "./device-library";
import type { Profile } from "./desktop";
import { clampWidth, parseLayout, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH } from "./sidebar-layout";

describe("session manager width", () => {
  it("keeps the width between the minimum and the maximum", () => {
    expect(clampWidth(10, 1920)).toBe(SIDEBAR_MIN_WIDTH);
    expect(clampWidth(9999, 1920)).toBe(SIDEBAR_MAX_WIDTH);
    expect(clampWidth(320, 1920)).toBe(320);
  });

  it("leaves most of a narrow window to the workspace", () => {
    expect(clampWidth(560, 900)).toBe(540);
    expect(clampWidth(560, 600)).toBe(360);
  });

  it("falls back to the minimum for unusable input", () => {
    expect(clampWidth(Number.NaN)).toBe(SIDEBAR_MIN_WIDTH);
    expect(clampWidth(-40)).toBe(SIDEBAR_MIN_WIDTH);
    expect(clampWidth(240.6)).toBe(241);
  });
});

describe("stored session manager layout", () => {
  it("defaults to the responsive width, expanded, detailed", () => {
    expect(parseLayout(null)).toEqual({ width: null, collapsed: false, compact: false });
    expect(parseLayout("nonsense")).toEqual({ width: null, collapsed: false, compact: false });
    expect(parseLayout([1, 2])).toEqual({ width: null, collapsed: false, compact: false });
  });

  it("reads a saved width, collapse and density", () => {
    expect(parseLayout({ width: 300, collapsed: true, compact: true }))
      .toEqual({ width: 300, collapsed: true, compact: true });
  });

  it("ignores malformed fields instead of throwing", () => {
    expect(parseLayout({ width: "300", collapsed: "yes", compact: 1 }))
      .toEqual({ width: null, collapsed: false, compact: false });
    expect(parseLayout({ width: -5 })).toEqual({ width: null, collapsed: false, compact: false });
  });
});

describe("manual session order", () => {
  const entries = ["Zulu", "alpha", "Mike"].map((name) => ({ name }));
  const id = (entry: { name: string }) => `device:${entry.name.toLowerCase()}`;
  const state = { folders: [], collapsed: [], order: { "/": ["device:alpha", "device:zulu"] } };

  it("uses the stored order first and appends new entries by name", () => {
    expect(orderedEntries(entries, id, state, "/").map((entry) => entry.name)).toEqual(["alpha", "Zulu", "Mike"]);
  });

  it("keeps an empty order alphabetical and numeric-aware", () => {
    const numbered = ["server10", "Server2", "server1"].map((name) => ({ name }));
    const empty = { folders: [], collapsed: [], order: {} };
    expect(orderedEntries(numbered, id, empty, "/").map((entry) => entry.name)).toEqual(["server1", "Server2", "server10"]);
  });
});

describe("folder tree paths", () => {
  const profile = (id: string, group: string) =>
    ({ id, name: id, host: "10.0.0.1", username: "", port: null, group, protocol: "ssh" } as unknown as Profile);

  it("lists every folder and subfolder, parents before children", () => {
    const tree = deviceFolders([profile("a", "Core/Edge"), profile("b", "Storage")], ["Empty"]);
    const paths = folderPaths(tree);
    expect(paths).toEqual(["Empty", "Core", "Core/Edge", "Storage"]);
    expect(paths.indexOf("Core")).toBeLessThan(paths.indexOf("Core/Edge"));
  });

  it("returns nothing for a flat library", () => {
    expect(folderPaths(deviceFolders([profile("a", "")]))).toEqual([]);
  });
});

describe("outermost folder selection", () => {
  it("drops folders nested inside another selected folder", () => {
    expect(outermostFolders(["Lab", "Lab/Routers", "Lab/Routers/Core", "Storage"]))
      .toEqual(["Lab", "Storage"]);
    expect(outermostFolders(["Lab/Routers/Core", "Lab/Routers"])).toEqual(["Lab/Routers"]);
  });

  it("keeps siblings and folders that merely share a name prefix", () => {
    expect(outermostFolders(["Lab", "LabArchive"])).toEqual(["Lab", "LabArchive"]);
    expect(outermostFolders(["Net/A", "Net/B"])).toEqual(["Net/A", "Net/B"]);
  });

  it("removes duplicates and blank entries", () => {
    expect(outermostFolders(["Lab", "Lab", "", "Storage"])).toEqual(["Lab", "Storage"]);
    expect(outermostFolders([])).toEqual([]);
  });
});
