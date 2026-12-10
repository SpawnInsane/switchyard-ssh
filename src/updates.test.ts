import { describe, expect, it } from "vitest";
import { describeUpdate, downloadProgress, notesPreview, parseUpdatePreferences, publishedLabel, releasePageUrl, type UpdateInfo } from "./updates";

const release = (overrides: Partial<UpdateInfo> = {}): UpdateInfo => ({
  tag: "v0.2.0",
  name: "Switchyard SSH 0.2.0",
  url: "https://github.com/SpawnInsane/switchyard-ssh/releases/tag/v0.2.0",
  publishedAt: "2026-12-01T10:00:00Z",
  notes: "- Fix a bug",
  prerelease: false,
  ...overrides,
});

describe("update preferences", () => {
  it("defaults to checking automatically without pre-releases", () => {
    expect(parseUpdatePreferences(null)).toEqual({ auto: true, prereleases: false });
  });

  it("reads stored preferences and ignores malformed values", () => {
    expect(parseUpdatePreferences(JSON.stringify({ auto: false, prereleases: true }))).toEqual({ auto: false, prereleases: true });
    expect(parseUpdatePreferences(JSON.stringify({ auto: "no", prereleases: "yes" }))).toEqual({ auto: true, prereleases: false });
    expect(parseUpdatePreferences("{oops")).toEqual({ auto: true, prereleases: false });
  });
});

describe("update presentation", () => {
  it("describes an available update and the up-to-date state", () => {
    expect(describeUpdate(release(), "v0.1.0-rc.5")).toBe("Update available: v0.2.0 (installed v0.1.0-rc.5).");
    expect(describeUpdate(release({ tag: "v0.2.0-rc.1", prerelease: true }), "v0.1.0")).toContain("pre-release");
    expect(describeUpdate(null, "v0.1.0")).toBe("Switchyard SSH is up to date (v0.1.0).");
  });

  it("keeps release notes readable and bounded", () => {
    expect(notesPreview("<!-- hidden -->\n- one\n\n\n\n- two  \n")).toBe("- one\n\n- two");
    expect(notesPreview("x".repeat(20), 10)).toBe("xxxxxxxxxx…");
  });

  it("reports download progress with and without a total size", () => {
    expect(downloadProgress(0, 100)).toEqual({ percent: 0, text: "Downloading… 0%" });
    expect(downloadProgress(42, 100)).toEqual({ percent: 42, text: "Downloading… 42%" });
    expect(downloadProgress(150, 100)).toEqual({ percent: 100, text: "Downloading… 100%" });
    expect(downloadProgress(2 * 1024 * 1024, null)).toEqual({ percent: null, text: "Downloading… 2.0 MB" });
    expect(downloadProgress(-5, 0).percent).toBeNull();
  });

  it("formats the publish date", () => {
    expect(publishedLabel("2026-12-01T10:00:00Z")).toBe("Published 2026-12-01");
    expect(publishedLabel(null)).toBe("");
    expect(publishedLabel("not a date")).toBe("");
  });
});

describe("release page target", () => {
  it("opens the available update's page, or the installed version's page when up to date", () => {
    expect(releasePageUrl(release(), "0.3.0")).toBe("https://github.com/SpawnInsane/switchyard-ssh/releases/tag/v0.2.0");
    expect(releasePageUrl(null, "0.3.0")).toBe("https://github.com/SpawnInsane/switchyard-ssh/releases/tag/v0.3.0");
    expect(releasePageUrl(null, "v0.3.0")).toBe("https://github.com/SpawnInsane/switchyard-ssh/releases/tag/v0.3.0");
  });
});
