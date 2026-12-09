export interface UpdateInfo {
  tag: string;
  name: string;
  url: string;
  publishedAt: string | null;
  notes: string;
  prerelease: boolean;
}

export interface UpdatePreferences {
  /** Check GitHub for a newer release when the app starts. */
  auto: boolean;
  /** Offer pre-release and release-candidate versions as updates. */
  prereleases: boolean;
}

export function defaultUpdatePreferences(): UpdatePreferences {
  return { auto: true, prereleases: false };
}

export function parseUpdatePreferences(raw: string | null): UpdatePreferences {
  if (!raw) return defaultUpdatePreferences();
  try {
    const value = JSON.parse(raw) as Partial<UpdatePreferences> | null;
    if (typeof value !== "object" || value === null) return defaultUpdatePreferences();
    return { auto: value.auto !== false, prereleases: value.prereleases === true };
  } catch {
    return defaultUpdatePreferences();
  }
}

export function describeUpdate(info: UpdateInfo | null, current: string): string {
  if (!info) return `Switchyard SSH is up to date (${current}).`;
  return `Update available: ${info.tag} (installed ${current})${info.prerelease ? " — pre-release" : ""}.`;
}

/** Release notes arrive as Markdown; show a plain-text preview and cap the length. */
export function notesPreview(notes: string, limit = 1200): string {
  const text = notes
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const characters = [...text];
  return characters.length > limit ? `${characters.slice(0, limit).join("").trimEnd()}…` : text;
}

/** Turn downloaded byte counts into a progress percentage and status line. */
export function downloadProgress(received: number, total: number | null | undefined): { percent: number | null; text: string } {
  const bytes = Math.max(0, received);
  if (!total || total <= 0) {
    return { percent: null, text: `Downloading… ${(bytes / (1024 * 1024)).toFixed(1)} MB` };
  }
  const percent = Math.min(100, Math.round((bytes / total) * 100));
  return { percent, text: `Downloading… ${percent}%` };
}

export function publishedLabel(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `Published ${date.toISOString().slice(0, 10)}`;
}
