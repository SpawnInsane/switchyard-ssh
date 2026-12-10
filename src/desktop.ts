import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { UpdateInfo } from "./updates";

export { isTauri as isDesktop };

export function checkForUpdate(current: string, includePrereleases: boolean): Promise<UpdateInfo | null> {
  if (!isTauri()) throw new Error("Open the desktop app to check for updates.");
  return invoke("check_for_update", { current, includePrereleases });
}

export function openReleasePage(url: string): Promise<void> {
  if (!isTauri()) throw new Error("Open the desktop app to open a release page.");
  return invoke("open_release_page", { url });
}

export function openIssuePage(url: string): Promise<void> {
  if (!isTauri()) throw new Error("Open the desktop app to open an issue form.");
  return invoke("open_issue_page", { url });
}

export interface UpdateProgress {
  event: "started" | "downloading" | "installing";
  version?: string;
  chunk?: number;
  total?: number | null;
}

export function installUpdate(includePrereleases: boolean, onProgress: (progress: UpdateProgress) => void): Promise<string> {
  if (!isTauri()) throw new Error("Open the desktop app to install updates.");
  const progress = new Channel<UpdateProgress>();
  progress.onmessage = onProgress;
  return invoke("install_update", { includePrereleases, progress });
}

export function restartApp(): Promise<void> {
  if (!isTauri()) throw new Error("Open the desktop app to restart.");
  return invoke("restart_app");
}

export interface ExpectSend {
  expect: string;
  send: string;
  timeoutMs?: number | null;
}

export interface LogonActions {
  initialCommand: string;
  sendInitialCarriageReturn: boolean;
  expectSend: ExpectSend[];
}

export type LogMode = "raw" | "screen";

export interface LogSettings {
  mode: LogMode;
  filename: string;
  startOnConnect: boolean;
  timestamp: boolean;
  midnightRollover: boolean;
  uniqueName: boolean;
  append: boolean;
}

export const defaultLogSettings = (): LogSettings => ({
  mode: "raw",
  filename: "",
  startOnConnect: false,
  timestamp: false,
  midnightRollover: false,
  uniqueName: true,
  append: false,
});

export interface Endpoint {
  host: string;
  username: string;
  port: number | null;
  options?: SshOptions;
  terminal?: DeviceTerminalPreferences;
  logon?: LogonActions;
  logging?: LogSettings;
  credentialId?: string | null;
}

export interface KnownHost {
  line: number;
  hosts: string;
  keyType: string;
  fingerprint: string | null;
  hashed: boolean;
}

export interface Credential {
  id: string;
  name: string;
  username: string;
  /** Logins carried by a settings import belong to their devices only. */
  scope: "shared" | "session";
}

export function listCredentials(): Promise<Credential[]> {
  return isTauri() ? invoke("list_credentials") : Promise.resolve([]);
}

export function saveCredential(id: string | null, fields: {
  name: string; username: string; password: string | null;
}): Promise<Credential[]> {
  return invoke("save_credential", { id, fields });
}

export function deleteCredential(id: string): Promise<Credential[]> {
  return invoke("delete_credential", { id });
}

/** A login a settings export carried, still encrypted. */
export interface ExportedLogin {
  name: string;
  username: string;
  secret: string;
  /** True when the export's shared Credentials store defines this login. */
  shared: boolean;
}

export interface LoginImport {
  /** One entry per submitted login: the vault id, or null when it was not stored. */
  ids: (string | null)[];
  imported: number;
  /** Logins whose password needs the export's configuration passphrase. */
  locked: number;
  /** Logins whose username or password was unusable. */
  skipped: number;
}

export function importSettingsLogins(passphrase: string, logins: ExportedLogin[]): Promise<LoginImport> {
  if (isTauri()) return invoke("import_settings_logins", { passphrase, logins });
  // The browser preview has no credential store, so it imports the devices and
  // leaves every login out without asking for a passphrase it cannot use.
  return Promise.resolve({ ids: logins.map(() => null), imported: 0, locked: 0, skipped: 0 });
}

export type TerminalTheme = "dark" | "light" | "solarized" | "system";
export type TerminalCursor = "bar" | "block" | "underline";
export type TerminalType = "xterm-256color" | "xterm" | "vt100" | "vt102" | "vt220" | "vt320" | "ansi" | "scoansi" | "linux" | "dumb";

export interface DeviceTerminalPreferences {
  theme?: TerminalTheme | null;
  fontSize?: number | null;
  scrollback?: number | null;
  columns?: number | null;
  rows?: number | null;
  cursor?: TerminalCursor | null;
  term?: TerminalType | null;
}

export interface SshOptions {
  identityFile: string;
  certificateFile: string;
  jumpHost: string;
  keepAlive: number | null;
  socksPort: number | null;
  compression: boolean;
  forwardAgent: boolean;
  forwardX11: boolean;
  tcpForward?: TcpForward | null;
  forwards?: TcpForward[];
}

export interface TcpForward {
  direction: "local" | "remote";
  listenPort: number;
  targetHost: string;
  targetPort: number;
}

export interface ProfileFields extends Endpoint {
  description?: string;
  name: string;
  group: string;
  protocol?: SessionKind;
}

export interface Profile extends ProfileFields {
  id: string;
}

export interface ProfileEdit {
  description?: string;
  group?: string;
  username?: string;
  port?: { mode: "default" } | { mode: "explicit"; value: number };
}

export type SessionKind = "ssh" | "sftp" | "local" | "serial" | "telnet" | "raw";
export interface SerialOptions {
  port: string;
  baud: number;
  dataBits: number;
  stopBits: number;
  parity: string;
  flow: string;
}
export type SessionEvent = { type: "output"; data: string }
  | { type: "exit"; status: string }
  | { type: "logError"; message: string };

interface TerminalSize {
  cols: number;
  rows: number;
}

const previewKey = "switchyard-browser-preview-profiles";

export async function listProfiles(): Promise<Profile[]> {
  if (isTauri()) return invoke("list_profiles");
  return JSON.parse(localStorage.getItem(previewKey) ?? "[]") as Profile[];
}

export async function saveProfile(id: string | null, fields: ProfileFields): Promise<Profile[]> {
  if (isTauri()) return invoke("save_profile", { id, fields });
  const profiles = await listProfiles();
  const device = { ...fields, id: id ?? crypto.randomUUID() };
  const next = id ? profiles.map((profile) => profile.id === id ? device : profile) : [...profiles, device];
  localStorage.setItem(previewKey, JSON.stringify(next));
  return next;
}

export async function deleteProfile(id: string): Promise<Profile[]> {
  if (isTauri()) return invoke("delete_profile", { id });
  const next = (await listProfiles()).filter((profile) => profile.id !== id);
  localStorage.setItem(previewKey, JSON.stringify(next));
  return next;
}

export async function updateProfiles(ids: string[], edit: ProfileEdit): Promise<Profile[]> {
  if (isTauri()) return invoke("update_profiles", { ids, edit });
  const selected = new Set(ids);
  const profiles = await listProfiles();
  if (profiles.filter((profile) => selected.has(profile.id)).length !== selected.size) {
    throw new Error("One or more selected devices no longer exist.");
  }
  const next = profiles.map((profile) => selected.has(profile.id) ? {
    ...profile,
    description: edit.description?.trim() ?? profile.description,
    group: edit.group?.trim() ?? profile.group,
    username: edit.username?.trim() ?? profile.username,
    port: edit.port ? edit.port.mode === "explicit" ? edit.port.value : null : profile.port,
  } : profile);
  localStorage.setItem(previewKey, JSON.stringify(next));
  return next;
}

const normalizedFolder = (value: string) => value.split("/").map((part) => part.trim()).filter(Boolean).join("/");

export async function moveProfileEntries(folders: string[], ids: string[], destination: string): Promise<Profile[]> {
  if (isTauri()) return invoke("move_profile_entries", { folders, ids, destination });
  const selected = new Set(ids);
  const profiles = await listProfiles();
  if (profiles.filter(({ id }) => selected.has(id)).length !== selected.size) {
    throw new Error("A selected session no longer exists.");
  }
  const moves = folders.map((from) => {
    const name = from.split("/").at(-1);
    return { from, to: destination ? `${destination}/${name}` : name };
  });
  const next = profiles.map((profile) => {
    const group = normalizedFolder(profile.group);
    const folder = moves.find(({ from }) => group === from || group.startsWith(`${from}/`));
    if (folder) return { ...profile, group: folder.to + group.slice(folder.from.length) };
    return selected.has(profile.id) ? { ...profile, group: destination } : profile;
  });
  localStorage.setItem(previewKey, JSON.stringify(next));
  return next;
}

export async function deleteProfileFolders(paths: string[], expectedIds: string[]): Promise<Profile[]> {
  if (isTauri()) return invoke("delete_profile_folders", { paths, expectedIds });
  const folders = [...new Set(paths.map(normalizedFolder).filter(Boolean))];
  if (!folders.length) throw new Error("Choose a folder to delete.");
  const profiles = await listProfiles();
  const matching = profiles.filter(({ group }) => {
    const current = normalizedFolder(group);
    return folders.some((folder) => current === folder || current.startsWith(`${folder}/`));
  });
  const ids = new Set(expectedIds);
  if (matching.length !== ids.size || matching.some(({ id }) => !ids.has(id))) {
    throw new Error("Folder contents changed. Review the folder and try again.");
  }
  const next = profiles.filter(({ id }) => !ids.has(id));
  localStorage.setItem(previewKey, JSON.stringify(next));
  return next;
}

export async function renameProfileFolder(from: string, to: string): Promise<Profile[]> {
  if (isTauri()) return invoke("rename_profile_folder", { from, to });
  const profiles = await listProfiles();
  const next = profiles.map((profile) => {
    const path = normalizedFolder(profile.group);
    if (path === to || path.startsWith(`${to}/`)) throw new Error("A folder already exists at the destination.");
    if (path !== from && !path.startsWith(`${from}/`)) return profile;
    const group = to + path.slice(from.length);
    if ([...group].length > 60) throw new Error("Folder paths must be at most 60 characters.");
    return { ...profile, group };
  });
  localStorage.setItem(previewKey, JSON.stringify(next));
  return next;
}

export async function validateEndpoint(endpoint: Endpoint): Promise<Endpoint> {
  if (isTauri()) return invoke("validate_endpoint", { endpoint });
  if (endpoint.username.startsWith("-") || !/^[a-z0-9_.@-]*$/i.test(endpoint.username)) {
    throw new Error("Enter a valid SSH username.");
  }
  return endpoint;
}

export async function startSession(
  endpoint: Endpoint | null,
  kind: SessionKind,
  serial: SerialOptions | null,
  useVault: boolean,
  profileId: string | null,
  size: TerminalSize,
  onEvent: (event: SessionEvent) => void,
): Promise<string> {
  if (!isTauri()) throw new Error("Open the desktop app to start a terminal session.");
  const output = new Channel<SessionEvent>(onEvent);
  if (kind === "serial") return invoke("start_serial_session", { options: serial, output });
  if (kind === "telnet" || kind === "raw") {
    return invoke("start_network_session", { options: { endpoint, kind }, ...size, output });
  }
  return invoke("start_session", { endpoint, kind, useVault, profileId, ...size, output });
}

export function listSerialPorts(): Promise<string[]> {
  return isTauri() ? invoke("list_serial_ports") : Promise.resolve([]);
}

export function writeSession(id: string, bytes: Uint8Array): Promise<void> {
  return invoke("write_session", { id, bytes: Array.from(bytes) });
}

export function resizeSession(id: string, size: TerminalSize): Promise<void> {
  return invoke("resize_session", { id, ...size });
}

export function closeSession(id: string): Promise<void> {
  return invoke("close_session", { id });
}

export function setLogging(id: string, enabled: boolean, settings?: LogSettings): Promise<string | null> {
  return invoke("set_session_logging", { id, enabled, settings: settings ?? null });
}

export function listKnownHosts(): Promise<KnownHost[]> {
  return isTauri() ? invoke("list_known_hosts") : Promise.resolve([]);
}

export function removeKnownHost(line: number): Promise<KnownHost[]> {
  if (!isTauri()) throw new Error("Open the desktop app to edit known hosts.");
  return invoke("remove_known_host", { line });
}

export async function printTranscript(text: string): Promise<boolean> {
  if (isTauri()) return invoke("open_printable", { text });
  const view = window.open("", "_blank", "width=900,height=700");
  if (!view) throw new Error("Allow pop-ups to print this transcript.");
  view.document.title = "Switchyard transcript";
  const pre = view.document.createElement("pre");
  pre.textContent = text;
  pre.style.cssText = "font: 12px/1.45 monospace; white-space: pre-wrap; padding: 16px;";
  view.document.body.append(pre);
  view.print();
  return true;
}

export async function importProfiles(entries: ProfileFields[]): Promise<Profile[]> {
  if (isTauri()) return invoke("import_profiles", { entries });
  const profiles = await listProfiles();
  for (const entry of entries) {
    if (!profiles.some(({ id: _, ...fields }) => JSON.stringify(fields) === JSON.stringify(entry))) {
      profiles.push({ ...entry, id: crypto.randomUUID() });
    }
  }
  localStorage.setItem(previewKey, JSON.stringify(profiles));
  return profiles;
}

const exportNames = {
  profiles: "switchyard-devices.json",
  commands: "switchyard-commands.json",
  transcript: "switchyard-transcript.txt",
  notes: "switchyard-notes.txt",
};

export async function saveText(kind: keyof typeof exportNames, text: string): Promise<boolean> {
  if (isTauri()) return invoke("save_text", { kind, text });
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const download = document.createElement("a");
  download.href = url;
  download.download = exportNames[kind];
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
