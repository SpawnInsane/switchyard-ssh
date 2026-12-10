/** The feedback forms the app can hand off to GitHub. */
export type FeedbackKind = "bug" | "feature";

export interface FeedbackContext {
  /** Installed application version, pre-filled for bug reports. */
  version: string;
  /** Operating system label offered by the bug template, when detected. */
  platform?: string | null;
}

const ISSUE_FORM = "https://github.com/SpawnInsane/switchyard-ssh/issues/new?";

const templates: Record<FeedbackKind, { file: string; title: string }> = {
  bug: { file: "bug-report.yml", title: "[Bug]: " },
  feature: { file: "feature-request.yml", title: "[Feature]: " },
};

/**
 * Map a user agent to the operating-system option the bug template offers.
 * Returns null when the platform cannot be named confidently.
 */
export function detectPlatform(userAgent: string): "Windows" | "macOS" | "Linux" | null {
  if (/Android/i.test(userAgent)) return null;
  if (/Windows NT/i.test(userAgent)) return "Windows";
  if (/Mac OS X|Macintosh/i.test(userAgent)) return "macOS";
  if (/Linux|X11/i.test(userAgent)) return "Linux";
  return null;
}

/** Build the GitHub issue form address, pre-filled with what the app already knows. */
export function buildIssueUrl(kind: FeedbackKind, context: FeedbackContext): string {
  const template = templates[kind];
  const params = new URLSearchParams({ template: template.file, title: template.title });
  if (kind === "bug") {
    if (context.version) params.set("app-version", context.version);
    if (context.platform) params.set("platform", context.platform);
  }
  return `${ISSUE_FORM}${params.toString()}`;
}
