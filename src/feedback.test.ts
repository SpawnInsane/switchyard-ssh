import { describe, expect, it } from "vitest";
import { buildIssueUrl, detectPlatform } from "./feedback";

const prefix = "https://github.com/SpawnInsane/switchyard-ssh/issues/new?";

describe("issue form links", () => {
  it("opens the bug report template with the version and platform pre-filled", () => {
    const url = new URL(buildIssueUrl("bug", { version: "v0.1.0", platform: "Linux" }));
    expect(`${url.origin}${url.pathname}?`).toBe(prefix);
    expect(url.searchParams.get("template")).toBe("bug-report.yml");
    expect(url.searchParams.get("title")).toBe("[Bug]: ");
    expect(url.searchParams.get("app-version")).toBe("v0.1.0");
    expect(url.searchParams.get("platform")).toBe("Linux");
  });

  it("opens the feature request template without bug-only fields", () => {
    const url = new URL(buildIssueUrl("feature", { version: "v0.1.0", platform: "Windows" }));
    expect(url.searchParams.get("template")).toBe("feature-request.yml");
    expect(url.searchParams.get("title")).toBe("[Feature]: ");
    expect(url.searchParams.has("app-version")).toBe(false);
    expect(url.searchParams.has("platform")).toBe(false);
  });

  it("omits the platform when it was not detected", () => {
    const url = new URL(buildIssueUrl("bug", { version: "v0.1.0", platform: null }));
    expect(url.searchParams.has("platform")).toBe(false);
  });

  it("encodes values instead of splicing them into the query", () => {
    const url = new URL(buildIssueUrl("bug", { version: "v0.1.0 & more", platform: "Windows" }));
    expect(url.searchParams.get("app-version")).toBe("v0.1.0 & more");
    expect(buildIssueUrl("bug", { version: "a&b", platform: null })).not.toContain("a&b");
  });
});

describe("platform detection", () => {
  it("names the platforms the bug template lists", () => {
    expect(detectPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("Windows");
    expect(detectPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_2)")).toBe("macOS");
    expect(detectPlatform("Mozilla/5.0 (X11; Linux x86_64)")).toBe("Linux");
  });

  it("leaves unknown and mobile platforms unset", () => {
    expect(detectPlatform("Mozilla/5.0 (Linux; Android 14; Pixel 8)")).toBe(null);
    expect(detectPlatform("SomethingElse/1.0")).toBe(null);
  });
});
