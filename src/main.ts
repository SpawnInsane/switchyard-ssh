import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import "@xterm/xterm/css/xterm.css";
import "./style.css";
import * as desktop from "./desktop";
import type { Endpoint, Profile, SerialOptions, SessionKind } from "./desktop";
import { icon, type Icon } from "./icons";
import { bindDeviceManager } from "./device-library";
import { bindSavedSessions } from "./saved-sessions";
import { bindSidebarLayout } from "./sidebar-layout";
import { bindCommandLibrary, type CommandTarget } from "./command-library";
import { bindContextMenu, bindContextMenuControls, openContextMenu, type ContextAction } from "./context-menu";
import { bindCredentialVault } from "./credential-vault";
import { buildDeviceBackup, keys, parseDevices, readStored, readTerminalPreferences } from "./workspace";
import type { SettingsLogin } from "./settings-export";
import type { Layout, SessionDescriptor, Snapshot, TerminalSettings } from "./workspace";
import { createHighlighter, type Highlighter } from "./highlight";
import { bindKeywordEditor, keywords } from "./keyword-highlighting";
import { LogonRunner, emptyLogonActions, formatExpectSend, parseExpectSend, type LogonActions } from "./logon";
import { bindCommandWindow, type SendScope } from "./command-window";
import { bindButtonBar } from "./button-bar";
import { describeUpdate, downloadProgress, notesPreview, parseUpdatePreferences, publishedLabel, releasePageUrl, type UpdateInfo } from "./updates";
import versionInfo from "./version.json";
import { buildIssueUrl, detectPlatform, type FeedbackKind } from "./feedback";
import { bindKnownHosts } from "./known-hosts";
import { defaultLogSettings } from "./desktop";
import type { LogSettings } from "./desktop";
import { protocolInfo } from "./protocols";

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
for (const item of document.querySelectorAll<HTMLElement>("[data-icon]")) {
  item.innerHTML = icon(item.dataset.icon as Icon);
}

const dialog = element<HTMLDialogElement>("connection-dialog");
const removeDialog = element<HTMLDialogElement>("remove-dialog");
const form = element<HTMLFormElement>("connection-form");
const formError = element("form-error");
const quickSave = element<HTMLInputElement>("quick-save");
const submit = element<HTMLButtonElement>("dialog-submit");
const removeConfirm = element<HTMLButtonElement>("remove-confirm");
const tabs = element("tabs");
const panes = element("panes");
const status = element("status");
const statusDot = element("status-dot");
const sessionAction = element<HTMLButtonElement>("session-action");
const manualConnect = element<HTMLButtonElement>("manual-connect");
const layoutPicker = element<HTMLSelectElement>("layout");
const toolsMenu = element<HTMLDetailsElement>("tools-menu");
const manager = element<HTMLDialogElement>("session-manager");
const findBar = element<HTMLFormElement>("find-bar");
const findTerm = element<HTMLInputElement>("find-term");
const findCase = element<HTMLInputElement>("find-case");
const findResult = element("find-result");
const logToggle = element<HTMLButtonElement>("session-logging");
const logPathButton = element<HTMLButtonElement>("show-log-path");
const forwardDirection = element<HTMLSelectElement>("forward-direction");
const terminalFields = {
  theme: "terminalTheme", cursor: "terminalCursor", fontSize: "terminalFontSize", scrollback: "terminalScrollback",
  columns: "terminalColumns", rows: "terminalRows", term: "terminalTerm",
} as const;

let profiles: Profile[] = [];
let profileRevision = 0;
let editing: Profile | null = null;
let dialogMode: "quick" | "device" | "defaults" = "quick";
let connectionDefaults = readStored<Partial<Pick<Endpoint, "username" | "port" | "options" | "terminal">>>(keys.defaults, {});
let libraryError = "";
let layout: Layout = "tabs";
let settings = readStored<TerminalSettings>(keys.settings, { theme: "dark", fontSize: 14, scrollback: 5000 });
let snapshots = readStored<Snapshot[]>(keys.snapshots, []);

type SessionState = "starting" | "open" | "stopping" | "ended";
interface Session extends SessionDescriptor {
  pane: HTMLElement;
  originalName: string;
  terminal: Terminal;
  fit: FitAddon;
  find: SearchAddon;
  state: SessionState;
  detail: string;
  id: string | null;
  removed: boolean;
  inputQueue: Promise<void>;
  pendingInput: Uint8Array[];
  logging: boolean;
  logPath: string | null;
  logPending: boolean;
  logSettings: LogSettings;
  received: Uint8Array;
  receivedTotal: number;
  inputHistory: string[];
  profileId: string | null;
  usingVault: boolean;
  highlight: Highlighter;
  logonRunner: LogonRunner | null;
  pendingInitial: (() => void) | null;
  decoder: TextDecoder;
}
const sessions: Session[] = [];
const selectedSessions = new Set<Session>();
let active: Session | null = null;
let deviceRestoreReady = false;

interface ReopenDevice {
  id: string;
  kind: "ssh" | "sftp";
  useVault?: boolean;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, content?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function iconButton(className: string, glyph: Icon, label: string) {
  const button = make("button", className);
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = icon(glyph);
  return button;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function address(endpoint: Endpoint) {
  const host = endpoint.host.includes(":") && !endpoint.host.startsWith("[") && endpoint.port
    ? `[${endpoint.host}]`
    : endpoint.host;
  return `${endpoint.username ? `${endpoint.username}@` : ""}${host}${endpoint.port ? `:${endpoint.port}` : ""}`;
}

function destination(session: SessionDescriptor) {
  if (session.kind === "local") return "This computer";
  if (session.kind === "serial") return session.serial?.port ?? "";
  return session.endpoint ? address(session.endpoint) : "";
}

const sessionKinds: Record<SessionKind, string> = {
  ssh: "SSH", sftp: "SFTP", local: "Local shell", serial: "Serial", telnet: "Telnet", raw: "Raw TCP",
};
const credentialVault = bindCredentialVault();

function profileKind(profile: Profile): SessionKind {
  const protocol = profile.protocol;
  return protocol === "sftp" || protocol === "telnet" || protocol === "raw" ? protocol : "ssh";
}

function renderDevices() {
  savedSessions.render();
}

function setProfiles(next: Profile[]) {
  profiles = next;
  profileRevision++;
  libraryError = "";
}

async function refreshDevices() {
  const revision = profileRevision;
  try {
    const next = await desktop.listProfiles();
    if (revision !== profileRevision) return true;
    setProfiles(next);
    renderDevices();
    return true;
  } catch (error) {
    if (revision !== profileRevision) return true;
    libraryError = errorMessage(error);
    if (profiles.length) message(libraryError);
    renderDevices();
    return false;
  }
}

function connectProfiles(devices: Profile[], kind: "ssh" | "sftp" = "ssh") {
  const used = sessions.filter((session) => session.state !== "ended").length;
  if (devices.length + used > 16) throw new Error("Choose fewer devices or close some sessions.");
  for (const device of devices) openSession(device, device.name, kind === "ssh" ? profileKind(device) : kind);
  requestAnimationFrame(() => fitTerminals(true));
}

function renderDevice(profile: Profile) {
  const row = make("div", "device");
  const connect = make("button", "device-connect");
  connect.type = "button";
  connect.title = `Double-click to connect to ${profile.name}`;
  connect.setAttribute("aria-label", profile.name);
  const emblem = make("span", "device-icon");
  emblem.innerHTML = icon("device");
  const label = make("span", "device-label");
  label.append(make("span", "device-name", profile.name), make("span", "device-address", address(profile)));
  connect.append(emblem, label);
  const edit = iconButton("icon-button device-edit", "edit", `Edit ${profile.name}`);
  edit.addEventListener("click", () => showDialog("device", profile));
  const transfer = iconButton("icon-button device-edit", "transfer", `Open SFTP for ${profile.name}`);
  transfer.addEventListener("click", () => openSession(profile, profile.name, "sftp"));
  if (profile.description) connect.title += ` · ${profile.description}`;
  row.append(connect, transfer, edit);
  return row;
}

function showDialog(
  mode: typeof dialogMode,
  profile: Profile | null = null,
  group = "",
  draft?: { endpoint: Endpoint; name: string },
) {
  dialogMode = mode;
  editing = profile;
  form.reset();
  (form.elements.namedItem("group") as HTMLInputElement).value = group;
  formError.hidden = true;
  const quick = mode === "quick";
  const defaults = mode === "defaults";
  const device = mode === "device";
  updateProfileFields();
  element("field-quick-save").hidden = !quick;
  element("field-host").hidden = defaults;
  element<HTMLInputElement>("host").required = !defaults;
  element("reset-connection-defaults").hidden = !defaults;
  element("field-protocol").hidden = !quick;
  element("field-device-protocol").hidden = !device;
  element("field-credential").hidden = !device || !desktop.isDesktop();
  element<HTMLSelectElement>("protocol").value = "ssh";
  element<HTMLSelectElement>("device-protocol").value = "ssh";
  element<HTMLDetailsElement>("connection-options").open = false;
  element<HTMLDetailsElement>("device-terminal-options").open = false;
  element<HTMLDetailsElement>("device-logon-options").open = false;
  element<HTMLDetailsElement>("device-logging-options").open = false;
  element("delete-device").hidden = !profile;
  element("dialog-title").textContent = defaults ? "Connection defaults" : quick ? "Quick connect" : profile ? "Edit device" : "Add device";
  submit.textContent = defaults ? "Save defaults" : quick ? "Connect" : "Save device";
  if (profile) {
    element<HTMLSelectElement>("device-protocol").value = profile.protocol ?? "ssh";
    for (const key of ["name", "description", "host", "group"] as const) {
      const field = form.elements.namedItem(key) as HTMLInputElement;
      field.value = String(profile[key] ?? "");
    }
  }
  if (draft) {
    element<HTMLInputElement>("name").value = draft.name;
    element<HTMLInputElement>("host").value = draft.endpoint.host;
  }
  const template = profile ?? draft?.endpoint ?? connectionDefaults;
  for (const key of ["username", "port"] as const) {
    (form.elements.namedItem(key) as HTMLInputElement).value = String(template[key] ?? "");
  }
  for (const [key, value] of Object.entries(template.options ?? {})) {
    const field = form.elements.namedItem(key);
    if (!(field instanceof HTMLInputElement)) continue;
    if (field.type === "checkbox") field.checked = value === true;
    else field.value = String(value ?? "");
  }
  for (const key of Object.keys(terminalFields) as (keyof typeof terminalFields)[]) {
    const field = form.elements.namedItem(terminalFields[key]) as HTMLInputElement | HTMLSelectElement;
    const value = template.terminal?.[key];
    field.value = key === "term" && value === "xterm-256color" ? "" : String(value ?? "");
  }
  const forward = template.options?.tcpForward;
  if (forward) {
    forwardDirection.value = forward.direction;
    (form.elements.namedItem("forwardHost") as HTMLInputElement).value = forward.targetHost;
    (form.elements.namedItem("listenPort") as HTMLInputElement).value = String(forward.listenPort);
    (form.elements.namedItem("targetPort") as HTMLInputElement).value = String(forward.targetPort);
  }
  const logon = profile?.logon ?? emptyLogonActions();
  (form.elements.namedItem("initialCommand") as HTMLInputElement).value = logon.initialCommand;
  (form.elements.namedItem("sendInitialCarriageReturn") as HTMLInputElement).checked = logon.sendInitialCarriageReturn;
  (form.elements.namedItem("expectSend") as HTMLTextAreaElement).value = formatExpectSend(logon.expectSend);
  const logging = profile?.logging ?? defaultLogSettings();
  (form.elements.namedItem("logMode") as HTMLSelectElement).value = logging.mode;
  (form.elements.namedItem("logFilename") as HTMLInputElement).value = logging.filename;
  (form.elements.namedItem("logStartOnConnect") as HTMLInputElement).checked = logging.startOnConnect;
  (form.elements.namedItem("logTimestamp") as HTMLInputElement).checked = logging.timestamp;
  (form.elements.namedItem("logMidnightRollover") as HTMLInputElement).checked = logging.midnightRollover;
  (form.elements.namedItem("logUniqueName") as HTMLInputElement).checked = logging.uniqueName;
  (form.elements.namedItem("logAppend") as HTMLInputElement).checked = logging.append;
  if (device) credentialVault.showForDevice(profile?.credentialId ?? null);
  updateForwardFields();
  updateProtocolHint();
  dialog.showModal();
  if (defaults) (form.elements.namedItem("username") as HTMLInputElement).focus();
  else element<HTMLInputElement>(quick ? "host" : "name").focus();
}

function updateProfileFields() {
  const show = dialogMode === "device" || (dialogMode === "quick" && quickSave.checked);
  for (const id of ["field-name", "field-group", "field-description"]) element(id).hidden = !show;
  element<HTMLInputElement>("name").required = show;
}

quickSave.addEventListener("change", updateProfileFields);

function updateForwardFields() {
  const fields = element("forward-fields");
  fields.hidden = !forwardDirection.value;
  for (const input of fields.querySelectorAll("input")) input.required = !fields.hidden;
}
forwardDirection.addEventListener("change", updateForwardFields);

const deviceProtocol = element<HTMLSelectElement>("device-protocol");
const quickProtocol = element<HTMLSelectElement>("protocol");
function updateProtocolHint() {
  const select = dialogMode === "quick" ? quickProtocol : deviceProtocol;
  const info = protocolInfo(select.value as SessionKind);
  const port = form.elements.namedItem("port") as HTMLInputElement;
  port.placeholder = info ? `Default ${info.defaultPort}` : "SSH default";
  if (dialogMode === "device") {
    element("field-credential").hidden = !desktop.isDesktop() || !info?.vault;
  }
}
deviceProtocol.addEventListener("change", updateProtocolHint);
quickProtocol.addEventListener("change", updateProtocolHint);
form.addEventListener("invalid", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const options = target.closest("details");
  if (options) options.open = true;
}, { capture: true });

function readLogonFields(fields: FormData): LogonActions {
  const parsed = parseExpectSend(String(fields.get("expectSend") ?? ""));
  if (parsed.error) throw new Error(parsed.error);
  return {
    initialCommand: String(fields.get("initialCommand") ?? "").trim(),
    sendInitialCarriageReturn: fields.has("sendInitialCarriageReturn"),
    expectSend: parsed.steps,
  };
}

function readLoggingFields(fields: FormData): LogSettings {
  const filename = String(fields.get("logFilename") ?? "").trim();
  if ([...filename].length > 120 || /[\\/:*?"<>|\u0000-\u001f]/.test(filename) || filename.startsWith(".")) {
    throw new Error("Use a log file name without folders, colons, or control characters.");
  }
  return {
    ...defaultLogSettings(),
    mode: fields.get("logMode") === "screen" ? "screen" : "raw",
    filename,
    startOnConnect: fields.has("logStartOnConnect"),
    timestamp: fields.has("logTimestamp"),
    midnightRollover: fields.has("logMidnightRollover"),
    uniqueName: fields.has("logUniqueName"),
    append: fields.has("logAppend"),
  };
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const fields = new FormData(form);
  const value = (key: string) => String(fields.get(key) ?? "").trim();
  const number = (key: string) => value(key) ? Number(value(key)) : null;
  let terminal: Endpoint["terminal"];
  let logon: LogonActions;
  let logging: LogSettings;
  try {
    terminal = readTerminalPreferences(Object.fromEntries(Object.entries(terminalFields).map(([key, name]) => [key, value(name)])));
    logon = readLogonFields(fields);
    logging = readLoggingFields(fields);
  } catch (error) {
    formError.textContent = errorMessage(error);
    formError.hidden = false;
    return;
  }
  const endpoint: Endpoint = {
    host: value("host"),
    username: value("username"),
    port: number("port"),
    terminal,
    logon,
    logging,
    credentialId: dialogMode === "device" ? value("credentialId") || null : null,
    options: {
      identityFile: value("identityFile"), certificateFile: value("certificateFile"), jumpHost: value("jumpHost"),
      keepAlive: number("keepAlive"), socksPort: number("socksPort"),
      compression: fields.has("compression"), forwardAgent: fields.has("forwardAgent"), forwardX11: fields.has("forwardX11"),
      tcpForward: forwardDirection.value ? {
        direction: forwardDirection.value === "remote" ? "remote" : "local", targetHost: value("forwardHost"),
        listenPort: Number(value("listenPort")), targetPort: Number(value("targetPort")),
      } : null,
    },
  };
  const quick = dialogMode === "quick";
  const kind = element<HTMLSelectElement>("protocol").value as SessionKind;
  if (quick && availableSessionSlots() < 1) {
    formError.textContent = "Close a session before connecting.";
    formError.hidden = false;
    return;
  }
  if (quick && !quickSave.checked) {
    dialog.close();
    openSession(endpoint, endpoint.host || "SSH session", kind);
    return;
  }

  submit.disabled = true;
  formError.hidden = true;
  try {
    if (dialogMode === "defaults") {
      const { username, port, options, terminal } = await desktop.validateEndpoint({ ...endpoint, host: "localhost" });
      const next = { username, port, options, terminal };
      localStorage.setItem(keys.defaults, JSON.stringify(next));
      connectionDefaults = next;
      dialog.close();
      message("Connection defaults saved.");
      return;
    }
    const protocol = (quick ? kind : element<HTMLSelectElement>("device-protocol").value) as SessionKind;
    const saved = await desktop.saveProfile(editing?.id ?? null, {
      ...endpoint, name: value("name"), group: value("group"), description: value("description"), protocol,
    });
    setProfiles(saved);
    dialog.close();
    renderDevices();
    const added = saved.at(-1);
    if (quick && added) openSession(added, added.name, kind);
  } catch (error) {
    formError.textContent = errorMessage(error);
    formError.hidden = false;
  } finally {
    submit.disabled = false;
  }
});

let removingProfile: Profile | null = null;

function confirmRemoveProfile(profile: Profile) {
  removingProfile = profile;
  element("remove-description").textContent = `Remove ${profile.name} from the device library?`;
  removeDialog.showModal();
  element("remove-cancel").focus();
}

element("delete-device").addEventListener("click", () => {
  if (editing) confirmRemoveProfile(editing);
});
element("remove-cancel").addEventListener("click", () => {
  if (!removeConfirm.disabled) removeDialog.close();
});
removeConfirm.addEventListener("click", async () => {
  if (!removingProfile || removeConfirm.disabled) return;
  const profile = removingProfile;
  removeConfirm.disabled = true;
  try {
    setProfiles(await desktop.deleteProfile(profile.id));
    removeDialog.close();
    if (dialog.open) dialog.close();
    renderDevices();
  } catch (error) {
    removeDialog.close();
    if (dialog.open) {
      formError.textContent = errorMessage(error);
      formError.hidden = false;
    } else {
      message(errorMessage(error));
    }
  } finally {
    removeConfirm.disabled = false;
  }
});

const colors = {
  background: "#0b111a",
  foreground: "#d7e1ee",
  cursor: "#6be6b7",
  selectionBackground: "#2a4456",
  black: "#1b2735",
  red: "#f48586",
  green: "#81deb3",
  yellow: "#f1cb87",
  blue: "#88b7f3",
  magenta: "#c6a8ee",
  cyan: "#83d4e4",
  white: "#e8edf4",
};

const systemTheme = matchMedia("(prefers-color-scheme: dark)");

function terminalTheme(preference = settings.theme) {
  const theme = preference === "system" ? (systemTheme.matches ? "dark" : "light") : preference;
  if (theme === "light") {
    return {
      background: "#f6f8fb", foreground: "#102033", cursor: "#0c6149", selectionBackground: "#c1d9ef",
      black: "#163047", red: "#a42232", green: "#287044", yellow: "#775400", blue: "#245ea6",
      magenta: "#754694", cyan: "#146376", white: "#eef1f5",
    };
  }
  if (theme === "solarized") {
    return {
      background: "#002b36", foreground: "#93a1a1", cursor: "#eee8d5", selectionBackground: "#294f58",
      black: "#073642", red: "#dc322f", green: "#859900", yellow: "#b58900", blue: "#268bd2",
      magenta: "#d33682", cyan: "#2aa198", white: "#eee8d5",
    };
  }
  return colors;
}

function terminalOptions(endpoint: Endpoint | null) {
  const prefs = endpoint?.terminal;
  return {
    theme: terminalTheme(prefs?.theme ?? settings.theme),
    fontSize: prefs?.fontSize ?? settings.fontSize,
    scrollback: prefs?.scrollback ?? settings.scrollback,
    cursorStyle: prefs?.cursor ?? "bar",
  } as const;
}

function terminalSize(session: Session) {
  return { cols: session.terminal.cols, rows: session.terminal.rows };
}

function renderSessionStatus() {
  const count = sessions.filter((session) => session.state === "open").length;
  element("session-count").textContent = `${count} open ${count === 1 ? "session" : "sessions"}`;
  statusDot.dataset.state = active?.state ?? "ready";
  status.textContent = active
    ? `${active.detail} · ${destination(active)}`
    : "Ready";
  status.title = status.textContent;
  sessionAction.hidden = !active || active.state === "starting" || active.state === "stopping";
  sessionAction.textContent = active?.state === "ended" ? "Reconnect" : "Disconnect";
  manualConnect.hidden = !active?.usingVault || active.state !== "ended";
  logToggle.disabled = active?.state !== "open" || active.logPending;
  logToggle.textContent = active?.logging ? "Stop session log" : "Start session log";
  logPathButton.hidden = !active?.logPath;
  logPathButton.textContent = active?.logging ? "Recording · Log file" : "Log file";
  element<HTMLButtonElement>("export-transcript").disabled = !active;
  element<HTMLButtonElement>("print-transcript").disabled = !active;
  element<HTMLButtonElement>("terminal-find").disabled = !active;
  element<HTMLButtonElement>("terminal-hex").disabled = !active;
  element<HTMLButtonElement>("compose-terminal").disabled = active?.state !== "open";
}

function renderSessions() {
  element("tab-bar").hidden = sessions.length === 0;
  element("welcome").hidden = sessions.length > 0;
  if (!sessions.length) findBar.hidden = true;
  panes.dataset.layout = layout;
  tabs.replaceChildren();
  for (const session of sessions) {
    const selected = session === active;
    session.pane.hidden = layout === "tabs" && !selected;
    session.pane.classList.toggle("selected", selected);
    session.pane.querySelector<HTMLElement>(".tile-label")!.textContent =
      session.kind === "sftp" ? `SFTP · ${session.name}` : session.name;
    const tab = make("div", `tab${selected ? " selected" : ""}`);
    const select = make("button", "tab-select");
    select.type = "button";
    select.title = `${sessionKinds[session.kind]} · ${destination(session)}`;
    select.setAttribute("aria-pressed", String(selected));
    const marker = make("span", "tab-marker");
    marker.dataset.state = session.state;
    select.append(marker, make("span", "tab-name", session.kind === "sftp" ? `SFTP · ${session.name}` : session.name));
    select.addEventListener("click", () => selectSession(session));
    const close = iconButton("icon-button tab-close", "close", `Close ${session.name}`);
    close.addEventListener("click", () => void removeSession(session));
    bindContextMenu(tab, select, (event, anchor) => showSessionMenu(event, anchor, session));
    tab.append(select, close);
    tabs.append(tab);
  }
  renderSessionStatus();
  if (manager.open) renderSessionManager();
  rememberOpenDevices();
}

function rememberOpenDevices() {
  if (!deviceRestoreReady || !settings.reopenDevices) return;
  const entries: ReopenDevice[] = [];
  for (const session of sessions) {
    const { profileId, kind, state } = session;
    if (profileId && (kind === "ssh" || kind === "sftp") && (state === "starting" || state === "open")) {
      entries.push({ id: profileId, kind, useVault: session.usingVault });
    }
  }
  try {
    localStorage.setItem(keys.reopen, JSON.stringify(entries));
  } catch {
    message("Could not save startup tabs in local storage.");
  }
}

function restoreOpenDevices() {
  const startup = snapshots.find((snapshot) => snapshot.startup);
  if (startup && desktop.isDesktop()) {
    openSnapshot(startup);
  } else if (settings.reopenDevices && desktop.isDesktop()) {
    const stored = readStored<ReopenDevice[]>(keys.reopen, []);
    const entries = Array.isArray(stored) ? stored : [];
    const saved = new Map(profiles.map((profile) => [profile.id, profile]));
    for (const entry of entries.slice(0, 16)) {
      const profile = saved.get(entry?.id);
      if (profile && (entry.kind === "ssh" || entry.kind === "sftp")) {
        openSession(profile, profile.name, entry.kind, null, entry.useVault ?? true);
      }
    }
  }
  deviceRestoreReady = desktop.isDesktop();
  rememberOpenDevices();
}

function selectSession(session: Session, focus = true) {
  if (active !== session) {
    active?.find.clearDecorations();
    active = session;
    renderSessions();
    if (!findBar.hidden) findInTerminal();
  }
  fitTerminals(focus);
}

function fitTerminals(focus = false) {
  for (const session of sessions) {
    if (session.pane.hidden) continue;
    const { columns, rows } = session.endpoint?.terminal ?? {};
    if (columns == null && rows == null) {
      session.fit.fit();
    } else {
      const fitted = session.fit.proposeDimensions();
      const nextCols = columns ?? (fitted ? Math.min(fitted.cols, 1000) : session.terminal.cols);
      const nextRows = rows ?? (fitted ? Math.min(fitted.rows, 500) : session.terminal.rows);
      if (Number.isInteger(nextCols) && Number.isInteger(nextRows)
        && (nextCols !== session.terminal.cols || nextRows !== session.terminal.rows)) {
        session.terminal.resize(nextCols, nextRows);
      }
    }
  }
  if (focus) active?.terminal.focus();
}

function queueInput(session: Session, bytes: Uint8Array) {
  if (session.removed) return;
  if (!session.id) {
    // The PTY can ask the terminal questions before the backend returns the
    // session id — for example ConPTY's startup cursor-position query
    // (`ESC [ 6 n`). Hold the reply so it is delivered once the session opens;
    // dropping it stalls the PTY and it never prints anything.
    if (session.state === "starting") session.pendingInput.push(bytes);
    return;
  }
  if (session.state !== "open") return;
  const id = session.id;
  session.inputQueue = session.inputQueue.then(async () => {
    for (let offset = 0; offset < bytes.length && session.state === "open"; offset += 8192) {
      await desktop.writeSession(id, bytes.subarray(offset, offset + 8192));
    }
  }).catch((error: unknown) => {
    if (session.state === "open") {
      session.detail = errorMessage(error);
      renderSessionStatus();
    }
  });
}

function startLogon(session: Session, actions: LogonActions) {
  const send = (text: string) => queueInput(session, new TextEncoder().encode(text));
  const sendInitial = () => {
    const command = actions.initialCommand.trim();
    if (command) send(`${command.replace(/\r?\n$/, "")}\r`);
  };
  if (actions.sendInitialCarriageReturn) send("\r");
  if (!actions.expectSend.length) {
    if (actions.initialCommand.trim()) session.pendingInitial = sendInitial;
    return;
  }
  const runner = new LogonRunner(actions.expectSend, {
    onSend: (text) => send(text),
    onTimeout: (step) => {
      session.terminal.writeln(`\r\n[Switchyard] Logon automation timed out waiting for "${step.expect}".`);
    },
    onDone: () => {
      session.logonRunner = null;
      sendInitial();
    },
  });
  session.logonRunner = runner;
  runner.start();
}

async function beginLogging(session: Session) {
  if (!session.id || session.logging || session.logPending) return;
  session.logPending = true;
  renderSessionStatus();
  try {
    const path = await desktop.setLogging(session.id, true, session.logSettings);
    if (session.state !== "open" || session.removed) return;
    session.logging = Boolean(path);
    if (path) session.logPath = path;
  } catch (error) {
    session.terminal.writeln(`\r\n[Switchyard] ${errorMessage(error)}`);
  } finally {
    session.logPending = false;
    renderSessionStatus();
  }
}

function promptUsername(host: string, canRemember: boolean): Promise<{ username: string; remember: boolean } | null> {
  const dialog = element<HTMLDialogElement>("username-prompt");
  const form = element<HTMLFormElement>("username-prompt-form");
  const input = element<HTMLInputElement>("username-prompt-value");
  const hint = element("username-prompt-hint");
  const error = element("username-prompt-error");
  const rememberField = element("username-prompt-remember-field");
  const remember = element<HTMLInputElement>("username-prompt-remember");
  hint.textContent = `Enter the SSH username for ${host}. OpenSSH would otherwise try this computer's account.`;
  input.value = "";
  error.hidden = true;
  remember.checked = false;
  rememberField.hidden = !canRemember;
  return new Promise((resolve) => {
    const finish = (value: { username: string; remember: boolean } | null) => {
      form.removeEventListener("submit", submit);
      dialog.removeEventListener("close", dismissed);
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const submit = (event: Event) => {
      event.preventDefault();
      const value = input.value.trim();
      if (!value) {
        error.textContent = "Enter a username.";
        error.hidden = false;
        input.focus();
        return;
      }
      if (!/^[A-Za-z0-9_.@][A-Za-z0-9_.@-]{0,127}$/.test(value)) {
        error.textContent = "Use letters, digits, and _ . @ - only, not starting with a dash (up to 128).";
        error.hidden = false;
        input.focus();
        return;
      }
      finish({ username: value, remember: canRemember && remember.checked });
    };
    const dismissed = () => finish(null);
    form.addEventListener("submit", submit);
    dialog.addEventListener("close", dismissed);
    dialog.showModal();
    input.focus();
  });
}

/// Saves a username to a device so future connections skip the prompt.
function rememberUsername(profile: Profile, username: string): Promise<void> {
  const { id, ...fields } = profile;
  return desktop.saveProfile(id, { ...fields, username }).then((saved) => {
    setProfiles(saved);
    renderDevices();
  }).catch((error: unknown) => {
    message(`Could not save the username: ${errorMessage(error)}`);
  });
}

function openSession(endpoint: Endpoint | null, name: string, kind: SessionKind = "ssh", serial: SerialOptions | null = null, useVault = true) {
  if (endpoint && "id" in endpoint && typeof endpoint.id === "string" && !endpoint.username.trim()) {
    const id = endpoint.id;
    const current = profiles.find((profile) => profile.id === id);
    if (current?.username) endpoint = { ...endpoint, username: current.username };
  }
  const usingVault = useVault && Boolean(endpoint?.credentialId);
  if (endpoint && !usingVault && (kind === "ssh" || kind === "sftp") && !endpoint.username.trim()) {
    const device =
      "id" in endpoint && typeof endpoint.id === "string" ? (endpoint as unknown as Profile) : null;
    void promptUsername(endpoint.host, device !== null).then((choice) => {
      if (!choice) return;
      const connect = () =>
        openSession({ ...endpoint, username: choice.username }, name, kind, serial, useVault);
      if (device && choice.remember) {
        void rememberUsername(device, choice.username).then(connect);
      } else {
        connect();
      }
    });
    return;
  }
  const { columns, rows } = endpoint?.terminal ?? {};
  const terminal = new Terminal({
    ...terminalOptions(endpoint),
    cols: columns ?? 80,
    rows: rows ?? 24,
    fontFamily: '"Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace',
    lineHeight: 1.24,
    cursorBlink: true,
    allowProposedApi: true, // xterm's search addon uses terminal decorations.
  });
  const fit = new FitAddon();
  const find = new SearchAddon();
  terminal.loadAddon(fit);
  terminal.loadAddon(find);
  // Keep URLs received from SSH hosts as terminal text.
  terminal.parser.registerOscHandler(8, () => true);
  const pane = make("div", "terminal-pane");
  const paneLabel = make("button", "tile-label", kind === "sftp" ? `SFTP · ${name}` : name);
  paneLabel.type = "button";
  const surface = make("div", "terminal-content");
  surface.classList.toggle("fixed-terminal-grid", columns != null || rows != null);
  surface.classList.toggle("fixed-terminal-width", columns != null);
  pane.append(paneLabel, surface);
  panes.append(pane);
  const session: Session = {
    endpoint, name, originalName: name, kind, serial, pane, terminal, fit, find, state: "starting", detail: `Starting ${sessionKinds[kind]}`,
    id: null, removed: false, inputQueue: Promise.resolve(), pendingInput: [], logging: false, logPath: null, logPending: false,
    logSettings: endpoint?.logging ?? defaultLogSettings(),
    received: new Uint8Array(), receivedTotal: 0, inputHistory: [],
    profileId: endpoint && "id" in endpoint && typeof endpoint.id === "string" ? endpoint.id : null,
    usingVault: useVault && Boolean(endpoint?.credentialId),
    highlight: createHighlighter(() => keywords.rules()),
    logonRunner: null, pendingInitial: null, decoder: new TextDecoder(),
  };
  paneLabel.addEventListener("click", () => selectSession(session));
  bindContextMenu(paneLabel, paneLabel, (event, anchor) => showSessionMenu(event, anchor, session));
  bindContextMenu(surface, surface, (event, anchor) => showTerminalMenu(event, anchor, session));
  surface.addEventListener("pointerdown", () => {
    if (session !== active) selectSession(session, false);
  });
  find.onDidChangeResults(({ resultIndex, resultCount }) => {
    if (active === session && !findBar.hidden) {
      findResult.textContent = resultIndex < 0 ? `${resultCount} matches` : `${resultIndex + 1} of ${resultCount}`;
    }
  });
  sessions.push(session);
  active?.find.clearDecorations();
  active = session;
  renderSessions();
  terminal.open(surface);
  fitTerminals(true);
  if (!findBar.hidden) findInTerminal();
  terminal.onData((text) => queueInput(session, new TextEncoder().encode(text)));
  terminal.onBinary((text) => queueInput(session, Uint8Array.from(text, (byte) => byte.charCodeAt(0))));
  terminal.onResize((size) => {
    if (session.id && !session.removed) {
      void desktop.resizeSession(session.id, size).catch((error: unknown) => {
        if (session.state === "open") {
          session.detail = errorMessage(error);
          renderSessionStatus();
        }
      });
    }
  });

  if (session.usingVault) terminal.writeln("[Switchyard] Using a saved password. Verify the host key if prompted.");
  void desktop.startSession(endpoint, kind, serial, session.usingVault, session.profileId, terminalSize(session), (event) => {
    if (session.removed) return;
    if (event.type === "output") {
      const bytes = Uint8Array.from(atob(event.data), (byte) => byte.charCodeAt(0));
      recordBytes(session, bytes);
      terminal.write(session.highlight.feed(bytes));
      const text = session.decoder.decode(bytes, { stream: true });
      if (text && session.logonRunner) session.logonRunner.feed(text);
      if (session.pendingInitial) {
        const start = session.pendingInitial;
        session.pendingInitial = null;
        start();
      }
    } else if (event.type === "logError") {
      session.logging = false;
      session.detail = event.message;
      if (active === session) renderSessionStatus();
    } else {
      endSession(session, session.state === "stopping"
        ? "Disconnected"
        : `Session ended (${event.status})`);
    }
  }).then((id) => {
    if (session.removed) {
      void desktop.closeSession(id).catch((error: unknown) => console.error(error));
      return;
    }
    if (session.state === "ended") return;
    session.id = id;
    session.state = "open";
    session.detail = kind === "local" ? "Local shell open" : `${sessionKinds[kind]} session open`;
    renderSessions();
    if (session.pendingInput.length) {
      const queued = session.pendingInput;
      session.pendingInput = [];
      for (const chunk of queued) queueInput(session, chunk);
    }
    void desktop.resizeSession(id, terminalSize(session)).catch((error: unknown) => {
      if (session.state === "open" && !session.removed) {
        session.detail = errorMessage(error);
        renderSessionStatus();
      }
    });
    if (endpoint?.logon && (endpoint.logon.expectSend.length || endpoint.logon.initialCommand || endpoint.logon.sendInitialCarriageReturn)) {
      startLogon(session, endpoint.logon);
    }
    if (session.logSettings.startOnConnect) void beginLogging(session);
  }).catch((error: unknown) => {
    if (!session.removed) endSession(session, errorMessage(error));
  });
}

function endSession(session: Session, detail: string) {
  if (session.state === "ended") return;
  session.state = "ended";
  session.id = null;
  session.pendingInput = [];
  session.logging = false;
  session.logonRunner?.cancel();
  session.logonRunner = null;
  session.pendingInitial = null;
  session.detail = detail;
  session.terminal.writeln(`\r\n[Switchyard] ${detail}`);
  renderSessions();
}

async function disconnect(session: Session) {
  const id = session.id;
  if (!id) return;
  session.state = "stopping";
  session.detail = "Disconnecting";
  renderSessions();
  try {
    await desktop.closeSession(id);
  } catch (error) {
    if (session.state === "stopping" && !session.removed) {
      session.state = "open";
      session.detail = errorMessage(error);
      renderSessions();
    }
  }
}

async function removeSession(session: Session) {
  if (session.removed) return;
  session.removed = true;
  selectedSessions.delete(session);
  const index = sessions.indexOf(session);
  sessions.splice(index, 1);
  if (active === session) active = sessions[Math.min(index, sessions.length - 1)] ?? null;
  session.terminal.dispose();
  session.pane.remove();
  renderSessions();
  fitTerminals(!manager.open);
  if (active && !findBar.hidden) findInTerminal();
  if (session.id) {
    try {
      await desktop.closeSession(session.id);
    } catch (error) {
      status.textContent = errorMessage(error);
    }
  }
}

function reconnectSession(session: Session, useVault = session.usingVault) {
  const { endpoint, name, kind, serial } = session;
  void removeSession(session);
  openSession(endpoint, name, kind, serial ?? null, useVault);
}

function changeLayout(next: Layout) {
  layout = next;
  layoutPicker.value = next;
  renderSessions();
  fitTerminals();
}
layoutPicker.addEventListener("change", () => changeLayout(layoutPicker.value as Layout));

const searchColors = {
  matchBackground: "#658756", matchOverviewRuler: "#598c60",
  activeMatchBackground: "#e5bb66", activeMatchColorOverviewRuler: "#e5bb66",
};

function findInTerminal(previous = false, incremental = false) {
  if (!active) return;
  if (!findTerm.value) {
    active.find.clearDecorations();
    findResult.textContent = "";
    return;
  }
  const options = { caseSensitive: findCase.checked, incremental, decorations: searchColors };
  const matched = previous
    ? active.find.findPrevious(findTerm.value, options)
    : active.find.findNext(findTerm.value, options);
  if (!matched) findResult.textContent = "No matches";
}

function showFind() {
  if (!active) return;
  findBar.hidden = false;
  const selection = active.terminal.getSelection();
  if (selection && !/[\r\n]/.test(selection)) findTerm.value = selection.slice(0, 200);
  findInTerminal(false, true);
  findTerm.focus();
  findTerm.select();
}

element("terminal-find").addEventListener("click", showFind);
findTerm.addEventListener("input", () => findInTerminal(false, true));
findCase.addEventListener("change", () => findInTerminal());
element("find-previous").addEventListener("click", () => findInTerminal(true));
findBar.addEventListener("submit", (event) => {
  event.preventDefault();
  findInTerminal();
});

function closeFind() {
  findBar.hidden = true;
  active?.find.clearDecorations();
  fitTerminals(true);
}
element("find-close").addEventListener("click", closeFind);

const pasteDialog = element<HTMLDialogElement>("paste-dialog");
const pasteText = element<HTMLTextAreaElement>("paste-text");
const historyPicker = element<HTMLSelectElement>("composer-history");
const rememberInput = element<HTMLInputElement>("remember-input");
let pasteSession: Session | null = null;
function reviewInput(session: Session, text = "", paste = false, commandName?: string) {
  pasteSession = session;
  pasteText.value = text;
  element("paste-title").textContent = commandName ? `Review ${commandName}` : paste ? "Review multiline paste" : "Compose terminal input";
  element("paste-confirm").textContent = paste ? "Paste" : "Send";
  element("paste-target").textContent = `Target: ${session.name} · ${destination(session)}`;
  rememberInput.checked = false;
  element("remember-input-label").hidden = paste;
  element("composer-history-label").hidden = paste || session.inputHistory.length === 0;
  historyPicker.replaceChildren(new Option("Choose recent input", ""), ...session.inputHistory.map((item, index) =>
    new Option(item.split(/\r?\n/, 1)[0].slice(0, 75) || `Entry ${index + 1}`, String(index)),
  ));
  pasteDialog.showModal();
  pasteText.focus();
}
historyPicker.addEventListener("change", () => {
  if (!pasteSession || historyPicker.value === "") return;
  pasteText.value = pasteSession.inputHistory[Number(historyPicker.value)] ?? "";
  pasteText.focus();
});
element("compose-terminal").addEventListener("click", () => {
  if (active?.state === "open") reviewInput(active);
});
panes.addEventListener("paste", (event) => {
  const text = event.clipboardData?.getData("text") ?? "";
  const session = sessions.find((entry) => event.target instanceof Node && entry.pane.contains(event.target));
  if (!session || session.state !== "open" || !/[\r\n]/.test(text)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  reviewInput(session, text, true);
}, { capture: true });
element("paste-confirm").addEventListener("click", () => {
  const session = pasteSession;
  const text = pasteText.value;
  const remember = rememberInput.checked;
  pasteDialog.close();
  if (session?.state === "open" && !session.removed) {
    if (remember && text.trim()) {
      session.inputHistory = [text, ...session.inputHistory.filter((entry) => entry !== text)].slice(0, 30);
    }
    session.terminal.paste(text);
    session.terminal.focus();
  }
});
pasteDialog.addEventListener("close", () => {
  pasteText.value = "";
  pasteSession = null;
});

const renameTabDialog = element<HTMLDialogElement>("rename-tab-dialog");
const renameTabName = element<HTMLInputElement>("rename-tab-name");
const renameTabError = element("rename-tab-error");
let renamingTab: Session | null = null;

function renameTab(session: Session) {
  renamingTab = session;
  renameTabName.value = session.name;
  renameTabError.hidden = true;
  renameTabDialog.showModal();
  renameTabName.select();
}

element("rename-tab-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!renamingTab || renamingTab.removed) {
    renameTabDialog.close();
    return;
  }
  const name = renameTabName.value.trim();
  if (!name || /\p{Cc}/u.test(name)) {
    renameTabError.textContent = "Enter a tab name without control characters.";
    renameTabError.hidden = false;
    return;
  }
  renamingTab.name = name;
  renameTabDialog.close();
  renderSessions();
});

function assertSessionReady(session: Session) {
  if (session.removed || session.state !== "open") throw new Error("This session is no longer open.");
}

function commandTarget(session: Session): CommandTarget {
  const ready = () => !session.removed && session.state === "open";
  return {
    ready,
    review: (name, body) => {
      assertSessionReady(session);
      reviewInput(session, body, false, name);
    },
  };
}

function showSessionMenu(event: MouseEvent | KeyboardEvent, anchor: HTMLElement, session: Session) {
  const profile = profiles.find(({ id }) => id === session.profileId);
  const endpoint = session.endpoint;
  const reconnect = session.state === "ended";
  const edits: ContextAction[] = [
    { label: "Rename tab…", run: () => renameTab(session) },
    { label: "Reset tab name", disabled: session.name === session.originalName, run: () => {
      session.name = session.originalName;
      renderSessions();
    } },
  ];
  if (profile) edits.push({ label: "Edit saved session…", run: () => showDialog("device", profile) });
  else if (endpoint && !session.profileId) edits.push({
    label: "Save as session…", run: () => showDialog("device", null, "", { endpoint, name: session.name }),
  });
  openContextMenu(event, anchor, session.name, [
    [
      {
        label: reconnect ? "Reconnect" : "Disconnect",
        disabled: reconnect ? availableSessionSlots() < 1 : session.state !== "open",
        run: () => {
          if (session.removed) return;
          if (!reconnect && session.state === "open") return disconnect(session);
          if (!reconnect || session.state !== "ended") return;
          if (availableSessionSlots() < 1) throw new Error("Close a session before reconnecting.");
          reconnectSession(session);
        },
      },
      { label: "Clone session", disabled: availableSessionSlots() < 1, run: () => {
        if (session.removed || availableSessionSlots() < 1) return;
        openSession(endpoint, session.name, session.kind, session.serial ?? null, session.usingVault);
      } },
      ...(session.kind === "ssh" && endpoint ? [{ label: "Open SFTP", disabled: availableSessionSlots() < 1, run: () => {
        if (session.removed || availableSessionSlots() < 1) return;
        openSession(endpoint, session.name, "sftp", null, session.usingVault);
      } }] : []),
    ],
    edits,
    [
      { label: "Saved commands…", disabled: session.state !== "open", run: () => {
        assertSessionReady(session);
        commandLibrary.open(commandTarget(session));
      } },
      { label: "Save transcript…", run: () => session.removed ? undefined : saveText("transcript", getTranscript(session.terminal)) },
      { label: "Close tab", run: () => removeSession(session) },
    ],
  ], (error) => message(errorMessage(error)));
}

function showTerminalMenu(event: MouseEvent | KeyboardEvent, anchor: HTMLElement, session: Session) {
  const selection = session.terminal.getSelection();
  openContextMenu(event, anchor, session.name, [
    [
      { label: "Copy selection", disabled: !selection, run: () => navigator.clipboard.writeText(selection) },
      { label: "Review clipboard paste…", disabled: session.state !== "open", run: async () => {
        assertSessionReady(session);
        const text = await navigator.clipboard.readText();
        assertSessionReady(session);
        if (text) reviewInput(session, text, true);
      } },
      { label: "Select all output", run: () => {
        if (!session.removed) session.terminal.selectAll();
      } },
    ],
    [
      { label: "Find in terminal…", run: () => {
        if (session.removed) return;
        selectSession(session, false);
        showFind();
      } },
      { label: "Compose input…", disabled: session.state !== "open", run: () => {
        assertSessionReady(session);
        reviewInput(session);
      } },
      { label: "Saved commands…", disabled: session.state !== "open", run: () => {
        assertSessionReady(session);
        commandLibrary.open(commandTarget(session));
      } },
    ],
  ], (error) => message(errorMessage(error)));
}

const sessionList = element("session-list");
const sessionFilter = element<HTMLInputElement>("session-filter");
const snapshotName = element<HTMLInputElement>("snapshot-name");
const snapshotList = element<HTMLSelectElement>("workspaces");
const workspaceError = element("workspace-error");

function availableSessionSlots() {
  return 16 - sessions.filter((session) => session.state !== "ended").length;
}

function updateBatchButtons() {
  const selected = [...selectedSessions];
  element<HTMLButtonElement>("disconnect-selected").disabled = !selected.some((session) => session.state === "open");
  element<HTMLButtonElement>("close-selected").disabled = !selected.length;
  const reconnectCount = selected.filter((session) => session.state === "ended").length;
  element<HTMLButtonElement>("reconnect-selected").disabled = reconnectCount === 0 || reconnectCount > availableSessionSlots();
  element<HTMLButtonElement>("clone-selected").disabled = selected.length !== 1 || availableSessionSlots() < 1;
  const index = selected.length === 1 ? sessions.indexOf(selected[0]) : -1;
  element<HTMLButtonElement>("move-session-earlier").disabled = index < 1;
  element<HTMLButtonElement>("move-session-later").disabled = index < 0 || index >= sessions.length - 1;
}

function renderSessionManager() {
  sessionList.replaceChildren();
  const needle = sessionFilter.value.trim().toLocaleLowerCase();
  const visible = sessions.filter((session) =>
    [session.name, destination(session), session.detail].some((field) => field.toLocaleLowerCase().includes(needle)),
  );
  for (const session of visible) {
    const row = make("div", "managed-session");
    const check = make("input", "");
    check.type = "checkbox";
    check.checked = selectedSessions.has(session);
    check.setAttribute("aria-label", `Select ${session.name}`);
    check.addEventListener("change", () => {
      if (check.checked) selectedSessions.add(session);
      else selectedSessions.delete(session);
      updateBatchButtons();
    });
    const label = make("button", "managed-label");
    label.type = "button";
    label.append(make("strong", "", `${session.name} · ${sessionKinds[session.kind]}`),
      make("span", "", `${session === active ? "Active · " : ""}${session.detail} · ${destination(session)}`));
    label.addEventListener("click", () => {
      manager.close();
      selectSession(session);
    });
    row.append(check, label);
    sessionList.append(row);
  }
  if (!visible.length) sessionList.append(make("p", "library-message", needle ? "No matching sessions." : "No sessions."));
  updateBatchButtons();
  updateSnapshotActions();
}

function selectedSnapshot() {
  return snapshots.find((snapshot) => snapshot.name === snapshotList.value);
}

function updateSnapshotActions() {
  const snapshot = selectedSnapshot();
  const canCapture = sessions.length > 0 && sessions.length <= 16;
  element<HTMLButtonElement>("save-workspace").disabled = !canCapture;
  for (const id of ["restore-workspace", "delete-workspace", "rename-workspace", "duplicate-workspace"]) {
    element<HTMLButtonElement>(id).disabled = !snapshot;
  }
  element<HTMLButtonElement>("update-workspace").disabled = !snapshot || !canCapture;
  const startup = element<HTMLButtonElement>("startup-workspace");
  startup.disabled = !snapshot || !desktop.isDesktop();
  startup.textContent = snapshot?.startup ? "Clear startup layout" : "Open on startup";
}

function renderSnapshots(selected = snapshotList.value) {
  snapshotList.replaceChildren();
  for (const snapshot of snapshots) {
    const label = snapshot.startup ? `${snapshot.name} (startup)` : snapshot.name;
    snapshotList.add(new Option(label, snapshot.name));
  }
  if (snapshots.some((snapshot) => snapshot.name === selected)) snapshotList.value = selected;
  snapshotList.disabled = snapshots.length === 0;
  updateSnapshotActions();
}

function setWorkspaceError(message: string) {
  workspaceError.textContent = message;
  workspaceError.hidden = !message;
}

function persistSnapshots(next: Snapshot[], selected?: string) {
  try {
    localStorage.setItem(keys.snapshots, JSON.stringify(next));
    snapshots = next;
    setWorkspaceError("");
    renderSnapshots(selected);
    return true;
  } catch (error) {
    setWorkspaceError(errorMessage(error));
    return false;
  }
}

function newSnapshotName() {
  const name = snapshotName.value.trim();
  if (name && !snapshots.some((snapshot) => snapshot.name.toLowerCase() === name.toLowerCase())) return name;
  setWorkspaceError(name ? "A layout with that name already exists." : "Enter a name for this layout.");
  snapshotName.focus();
  return null;
}

function captureSnapshot(name: string): Snapshot {
  return { name, layout, sessions: sessions.map(({ endpoint, kind, name, serial, usingVault }) =>
    ({ endpoint, kind, name, serial, useVault: usingVault })) };
}

function openSnapshot(snapshot: Snapshot) {
  changeLayout(snapshot.layout);
  for (const { endpoint, kind, name, serial, useVault } of snapshot.sessions) {
    openSession(endpoint, name, kind, serial ?? null, useVault ?? true);
  }
}

element("manage-sessions").addEventListener("click", () => {
  selectedSessions.clear();
  snapshotName.value = "";
  sessionFilter.value = "";
  setWorkspaceError("");
  renderSessionManager();
  renderSnapshots();
  manager.showModal();
  sessionFilter.focus();
});
sessionFilter.addEventListener("input", renderSessionManager);
snapshotList.addEventListener("change", () => {
  setWorkspaceError("");
  updateSnapshotActions();
});
element("disconnect-selected").addEventListener("click", () => {
  const targets = [...selectedSessions].filter((session) => session.state === "open");
  selectedSessions.clear();
  for (const session of targets) void disconnect(session);
});
element("close-selected").addEventListener("click", () => {
  for (const session of [...selectedSessions]) void removeSession(session);
});
element("reconnect-selected").addEventListener("click", () => {
  const targets = [...selectedSessions].filter((session) => session.state === "ended");
  if (!targets.length || targets.length > availableSessionSlots()) return;
  manager.close();
  for (const session of targets) reconnectSession(session);
});
element("clone-selected").addEventListener("click", () => {
  const [session] = selectedSessions;
  if (selectedSessions.size !== 1 || availableSessionSlots() < 1) return;
  manager.close();
  openSession(session.endpoint, session.name, session.kind, session.serial ?? null, session.usingVault);
});
function moveSelectedSession(offset: -1 | 1) {
  const [session] = selectedSessions;
  if (selectedSessions.size !== 1) return;
  const index = sessions.indexOf(session);
  const next = index + offset;
  if (!sessions[next]) return;
  const neighbor = sessions[next];
  sessions[index] = neighbor;
  sessions[next] = session;
  if (offset < 0) panes.insertBefore(session.pane, neighbor.pane);
  else panes.insertBefore(neighbor.pane, session.pane);
  renderSessions();
  fitTerminals();
}

element("move-session-earlier").addEventListener("click", () => moveSelectedSession(-1));
element("move-session-later").addEventListener("click", () => moveSelectedSession(1));
element("save-workspace").addEventListener("click", () => {
  const name = newSnapshotName();
  if (name && persistSnapshots([...snapshots, captureSnapshot(name)], name)) snapshotName.value = "";
});
element("delete-workspace").addEventListener("click", () => {
  const snapshot = selectedSnapshot();
  if (snapshot) persistSnapshots(snapshots.filter((entry) => entry !== snapshot));
});
element("rename-workspace").addEventListener("click", () => {
  const snapshot = selectedSnapshot();
  const name = newSnapshotName();
  if (!snapshot || !name) return;
  const next = snapshots.map((entry) => entry === snapshot ? { ...snapshot, name } : entry);
  if (persistSnapshots(next, name)) snapshotName.value = "";
});
element("duplicate-workspace").addEventListener("click", () => {
  const snapshot = selectedSnapshot();
  const name = newSnapshotName();
  if (!snapshot || !name) return;
  const copy = { name, layout: snapshot.layout, sessions: snapshot.sessions };
  if (persistSnapshots([...snapshots, copy], name)) snapshotName.value = "";
});
element("update-workspace").addEventListener("click", () => {
  const snapshot = selectedSnapshot();
  if (!snapshot) return;
  const updated = { ...captureSnapshot(snapshot.name), startup: snapshot.startup };
  persistSnapshots(snapshots.map((entry) => entry === snapshot ? updated : entry));
});
element("startup-workspace").addEventListener("click", () => {
  const snapshot = selectedSnapshot();
  if (!snapshot) return;
  persistSnapshots(snapshots.map((entry) => ({ ...entry, startup: entry === snapshot && !snapshot.startup })));
});
element("restore-workspace").addEventListener("click", () => {
  const snapshot = selectedSnapshot();
  if (!snapshot) return;
  if (snapshot.sessions.length > availableSessionSlots()) {
    setWorkspaceError("Close some sessions to make room for this layout.");
    return;
  }
  manager.close();
  openSnapshot(snapshot);
});

function message(text: string) {
  status.textContent = text;
  status.title = text;
}

logToggle.addEventListener("click", async () => {
  const session = active;
  if (!session?.id || session.logPending) return;
  session.logPending = true;
  renderSessionStatus();
  try {
    const path = await desktop.setLogging(session.id, !session.logging, session.logSettings);
    if (session.state !== "open" || session.removed) return;
    session.logging = Boolean(path);
    if (path) session.logPath = path;
  } catch (error) {
    session.detail = errorMessage(error);
  } finally {
    session.logPending = false;
    renderSessionStatus();
  }
});
logPathButton.addEventListener("click", () => {
  if (!active?.logPath) return;
  element<HTMLInputElement>("log-path").value = active.logPath;
  element<HTMLDialogElement>("log-dialog").showModal();
});

function getTranscript(terminal: Terminal) {
  const selected = terminal.getSelection();
  if (selected) return selected;
  const buffer = terminal.buffer.active;
  const lines: string[] = [];
  for (let index = 0; index < buffer.length; index += 1) {
    const line = buffer.getLine(index);
    if (!line) continue;
    const text = line.translateToString(!buffer.getLine(index + 1)?.isWrapped);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.join("\n").trimEnd();
}

async function saveText(kind: Parameters<typeof desktop.saveText>[0], text: string) {
  try {
    if (await desktop.saveText(kind, text)) message("File saved.");
  } catch (error) {
    message(errorMessage(error));
  }
}
element("export-transcript").addEventListener("click", () => {
  if (active) void saveText("transcript", getTranscript(active.terminal));
});
element("export-devices").addEventListener("click", () => {
  void saveText("profiles", buildDeviceBackup(profiles));
});

const importFile = element<HTMLInputElement>("import-file");
element("import-devices").addEventListener("click", () => importFile.click());

/**
 * Settings exports encrypt saved passwords with the export's configuration passphrase
 * (usually none). Ask for it only when the import could not read a password.
 */
function askExportPassphrase(locked: number, wrong: boolean): Promise<string | null> {
  const passphraseDialog = element<HTMLDialogElement>("export-passphrase");
  const passphraseForm = element<HTMLFormElement>("export-passphrase-form");
  const input = element<HTMLInputElement>("export-passphrase-value");
  const error = element("export-passphrase-error");
  const skip = element<HTMLButtonElement>("skip-export-passphrase");
  element("export-passphrase-hint").textContent = wrong
    ? `${locked} ${locked === 1 ? "login is" : "logins are"} still locked. Check the passphrase, or skip to import the devices without ${locked === 1 ? "that password" : "those passwords"}.`
    : `${locked} saved ${locked === 1 ? "login needs" : "logins need"} the configuration passphrase this export was protected with. Skip to import the devices without ${locked === 1 ? "that password" : "those passwords"}.`;
  error.hidden = true;
  input.value = "";
  passphraseDialog.showModal();
  input.focus();
  return new Promise((resolve) => {
    const finish = (value: string | null) => {
      passphraseForm.removeEventListener("submit", submit);
      skip.removeEventListener("click", cancel);
      passphraseDialog.removeEventListener("cancel", dismiss);
      input.value = "";
      if (passphraseDialog.open) passphraseDialog.close();
      resolve(value);
    };
    const submit = (event: SubmitEvent) => {
      event.preventDefault();
      const value = input.value;
      if (!value) {
        error.textContent = "Enter the export's configuration passphrase, or skip the logins.";
        error.hidden = false;
        return;
      }
      finish(value);
    };
    const cancel = () => finish(null);
    const dismiss = (event: Event) => {
      event.preventDefault();
      finish(null);
    };
    passphraseForm.addEventListener("submit", submit);
    skip.addEventListener("click", cancel);
    passphraseDialog.addEventListener("cancel", dismiss);
  });
}

async function collectLoginIds(logins: SettingsLogin[]): Promise<(string | null)[]> {
  const ids: (string | null)[] = logins.map(() => null);
  // Only logins that carry a password can be stored; retry just the ones the
  // passphrase could not unlock so an earlier success is never re-decrypted.
  let pending = logins.flatMap((login, index) => (login.secret ? [index] : []));
  let passphrase = "";
  let wrong = false;
  while (pending.length) {
    const result = await desktop.importSettingsLogins(passphrase, pending.map((index) => logins[index]));
    pending.forEach((index, slot) => {
      ids[index] = result.ids[slot] ?? null;
    });
    if (!result.locked) break;
    const entered = await askExportPassphrase(result.locked, wrong);
    if (entered === null) break;
    passphrase = entered;
    wrong = true;
    pending = pending.filter((index) => ids[index] === null);
  }
  return ids;
}

importFile.addEventListener("change", async () => {
  const file = importFile.files?.[0];
  importFile.value = "";
  if (!file) return;
  try {
    if (file.size > 32 * 1024 * 1024) throw new Error("Choose a device backup or settings export under 32 MB.");
    const { devices, logins, bindings } = parseDevices(await file.text(), file.name);
    const ids = await collectLoginIds(logins);
    const slots = new Map(logins.map((login, index) => [login.key, ids[index] ?? null]));
    devices.forEach((device, index) => {
      const key = bindings[index];
      if (!key) return;
      const id = slots.get(key) ?? null;
      if (id) device.credentialId = id;
    });
    const before = profiles.length;
    setProfiles(await desktop.importProfiles(devices));
    renderDevices();
    const added = profiles.length - before;
    const imported = logins.filter((_login, index) => Boolean(ids[index])).length;
    const left = logins.length - imported;
    const suffix = logins.length
      ? ` and ${imported} ${imported === 1 ? "login" : "logins"}${left ? ` (${left} password${left === 1 ? "" : "s"} left out)` : ""}.`
      : ".";
    message(`Imported ${added} ${added === 1 ? "device" : "devices"}${suffix}`);
  } catch (error) {
    message(`Import failed. ${errorMessage(error)}`);
  }
});

// ---- Update checks ------------------------------------------------------
const appVersion = versionInfo.version;
const updatePreferences = parseUpdatePreferences(localStorage.getItem(keys.updates));
const updateDialog = element<HTMLDialogElement>("update-dialog");
const updateStatus = element("update-status");
const updateResult = element("update-result");
const updateVersion = element("update-version");
const updatePublished = element("update-published");
const updateNotes = element("update-notes");
const updateOpenButton = element<HTMLButtonElement>("update-open");
const updateInstallButton = element<HTMLButtonElement>("update-install");
const updateAuto = element<HTMLInputElement>("update-auto");
const updatePrereleases = element<HTMLInputElement>("update-prereleases");
const appVersionButton = element<HTMLButtonElement>("app-version");
const appVersionNote = element("app-version-note");
let availableUpdate: UpdateInfo | null = null;
let updateCheckPending = false;

appVersionNote.hidden = true;
element("app-version-value").textContent = appVersion;
element("update-current").textContent = `Installed version ${appVersion}.`;
appVersionButton.title = `Switchyard SSH ${appVersion} — check for updates`;

// ---- Feedback forms -----------------------------------------------------
function openFeedbackForm(kind: FeedbackKind) {
  const url = buildIssueUrl(kind, { version: appVersion, platform: detectPlatform(navigator.userAgent) });
  if (!desktop.isDesktop()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void desktop.openIssuePage(url).catch((error) => message(errorMessage(error)));
}

element("report-bug").addEventListener("click", () => openFeedbackForm("bug"));
element("request-feature").addEventListener("click", () => openFeedbackForm("feature"));

updateAuto.checked = updatePreferences.auto;
updatePrereleases.checked = updatePreferences.prereleases;

function persistUpdatePreferences() {
  updatePreferences.auto = updateAuto.checked;
  updatePreferences.prereleases = updatePrereleases.checked;
  localStorage.setItem(keys.updates, JSON.stringify(updatePreferences));
}

function showUpdate(info: UpdateInfo | null) {
  availableUpdate = info;
  appVersionNote.hidden = !info;
  // The release page is always reachable: an update's page when one exists,
  // otherwise the installed version's page (see releasePageUrl).
  updateOpenButton.disabled = !desktop.isDesktop();
  updateInstallButton.disabled = !info || !desktop.isDesktop();
  updateResult.hidden = !info;
  if (!info) return;
  updateVersion.textContent = `${info.tag}${info.prerelease ? " · pre-release" : ""}`;
  updatePublished.textContent = publishedLabel(info.publishedAt);
  updateNotes.textContent = notesPreview(info.notes) || "No release notes were published for this release.";
}

async function checkForUpdates(manual: boolean) {
  if (updateCheckPending) return;
  updateCheckPending = true;
  const button = element<HTMLButtonElement>("update-check");
  button.disabled = true;
  updateStatus.textContent = "Checking GitHub for updates…";
  try {
    const info = await desktop.checkForUpdate(appVersion, updatePreferences.prereleases);
    showUpdate(info);
    updateStatus.textContent = describeUpdate(info, appVersion);
    if (manual) message(describeUpdate(info, appVersion));
  } catch (error) {
    showUpdate(null);
    updateStatus.textContent = errorMessage(error);
  } finally {
    updateCheckPending = false;
    button.disabled = false;
  }
}

function openUpdateDialog() {
  updateDialog.showModal();
  void checkForUpdates(false);
}

for (const trigger of [appVersionButton, element<HTMLButtonElement>("check-updates")]) {
  trigger.addEventListener("click", openUpdateDialog);
}
element("update-check").addEventListener("click", () => void checkForUpdates(true));
updateOpenButton.addEventListener("click", async () => {
  try {
    await desktop.openReleasePage(releasePageUrl(availableUpdate, appVersion));
  } catch (error) {
    updateStatus.textContent = errorMessage(error);
  }
});
for (const input of [updateAuto, updatePrereleases]) {
  input.addEventListener("change", () => {
    const channelChanged = updatePrereleases.checked !== updatePreferences.prereleases;
    persistUpdatePreferences();
    if (channelChanged && updateDialog.open) void checkForUpdates(false);
  });
}

const installDialog = element<HTMLDialogElement>("update-install-dialog");
const installMessage = element("update-install-message");
const installProgress = element("update-install-progress");
const installBar = element<HTMLProgressElement>("update-download");
const installStatus = element("update-install-status");
const installError = element("update-install-error");
const installConfirmButton = element<HTMLButtonElement>("update-install-confirm");
const installCancelButton = element<HTMLButtonElement>("update-install-cancel");
let installingUpdate = false;

updateInstallButton.addEventListener("click", () => {
  if (!availableUpdate) return;
  installMessage.textContent = `Download and install ${availableUpdate.tag}? Switchyard SSH will verify the download against its update key, install it, and restart.`;
  installProgress.hidden = true;
  installBar.value = 0;
  installBar.max = 100;
  installStatus.textContent = "";
  installError.textContent = "";
  installError.hidden = true;
  installConfirmButton.disabled = false;
  installCancelButton.disabled = false;
  installingUpdate = false;
  installDialog.showModal();
});

installCancelButton.addEventListener("click", () => {
  if (!installingUpdate) installDialog.close();
});

installConfirmButton.addEventListener("click", async () => {
  if (!availableUpdate || installingUpdate) return;
  installingUpdate = true;
  installConfirmButton.disabled = true;
  installCancelButton.disabled = true;
  installProgress.hidden = false;
  installError.hidden = true;
  installStatus.textContent = "Starting the download…";
  const target = availableUpdate.tag;
  let received = 0;
  let installing = false;
  try {
    await desktop.installUpdate(updatePreferences.prereleases, (event) => {
      if (event.event === "started") {
        installStatus.textContent = `Downloading ${event.version ?? target}…`;
      } else if (event.event === "downloading") {
        received += event.chunk ?? 0;
        const progress = downloadProgress(received, event.total);
        if (progress.percent === null) {
          installBar.removeAttribute("value");
        } else {
          installBar.max = 100;
          installBar.value = progress.percent;
        }
        installStatus.textContent = progress.text;
      } else if (event.event === "installing") {
        installing = true;
        installBar.value = installBar.max;
        installStatus.textContent = "Installing… Switchyard SSH will restart when the update is applied.";
      }
    });
    installStatus.textContent = "Update installed. Restarting…";
    message(`Installed ${target}.`);
    window.setTimeout(() => void desktop.restartApp(), 1_200);
  } catch (error) {
    // Windows exits the app while its installer runs, so a dropped call is expected.
    if (installing) {
      installStatus.textContent = "Installing… Switchyard SSH will restart when the update is applied.";
      return;
    }
    installError.textContent = errorMessage(error);
    installError.hidden = false;
    installConfirmButton.disabled = false;
    installCancelButton.disabled = false;
    installingUpdate = false;
  }
});
if (desktop.isDesktop() && updatePreferences.auto) {
  window.setTimeout(() => void checkForUpdates(false), 4_000);
}

const settingsDialog = element<HTMLDialogElement>("settings-dialog");
const selectedTheme = element<HTMLSelectElement>("terminal-theme");
const fontSize = element<HTMLInputElement>("terminal-font-size");
const scrollback = element<HTMLInputElement>("terminal-scrollback");
const reopenDevices = element<HTMLInputElement>("reopen-devices");
element("terminal-settings").addEventListener("click", () => {
  selectedTheme.value = settings.theme;
  fontSize.value = String(settings.fontSize);
  scrollback.value = String(settings.scrollback);
  reopenDevices.checked = Boolean(settings.reopenDevices);
  settingsDialog.showModal();
});

function updateTerminalSettings() {
  for (const { terminal, endpoint } of sessions) {
    terminal.options = terminalOptions(endpoint);
  }
  fitTerminals();
}
systemTheme.addEventListener("change", () => {
  if (settings.theme === "system" || sessions.some(({ endpoint }) => endpoint?.terminal?.theme === "system")) {
    updateTerminalSettings();
  }
});
element("terminal-settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  settings = {
    theme: selectedTheme.value as TerminalSettings["theme"], fontSize: fontSize.valueAsNumber,
    scrollback: scrollback.valueAsNumber, reopenDevices: reopenDevices.checked,
  };
  localStorage.setItem(keys.settings, JSON.stringify(settings));
  if (settings.reopenDevices) rememberOpenDevices();
  else localStorage.removeItem(keys.reopen);
  settingsDialog.close();
  updateTerminalSettings();
});

const notesText = element<HTMLTextAreaElement>("notes-text");
element("open-notes").addEventListener("click", () => {
  notesText.value = readStored(keys.notes, "");
  element<HTMLDialogElement>("notes-dialog").showModal();
});
notesText.addEventListener("input", () => localStorage.setItem(keys.notes, JSON.stringify(notesText.value)));
element("export-notes").addEventListener("click", () => void saveText("notes", notesText.value));
element("local-shell").addEventListener("click", () => openSession(null, "Local shell", "local"));

const serialDialog = element<HTMLDialogElement>("serial-dialog");
const serialForm = element<HTMLFormElement>("serial-form");
element("serial-console").addEventListener("click", () => {
  const list = element("serial-ports");
  const serialError = element("serial-error");
  list.replaceChildren();
  serialError.hidden = true;
  serialDialog.showModal();
  element("serial-port").focus();
  void desktop.listSerialPorts().then((ports) => {
    list.replaceChildren(...ports.map((port) => new Option(port, port)));
  }).catch((error: unknown) => {
    serialError.textContent = errorMessage(error);
    serialError.hidden = false;
  });
});
serialForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const fields = new FormData(serialForm);
  const get = (key: string) => String(fields.get(key) ?? "").trim();
  const port = get("port");
  if (!port) return;
  serialDialog.close();
  openSession(null, port, "serial", {
    port, baud: Number(get("baud")), dataBits: Number(get("dataBits")), stopBits: Number(get("stopBits")),
    parity: get("parity"), flow: get("flow"),
  });
});

const hexDialog = element<HTMLDialogElement>("hex-dialog");
let hexSession: Session | null = null;
let hexFrame = 0;
function renderHex() {
  if (!hexSession) return;
  const { received, receivedTotal, name } = hexSession;
  const rows: string[] = [];
  const hex = (value: number) => value.toString(16).padStart(2, "0");
  for (let index = 0; index < received.length; index += 16) {
    const row = received.subarray(index, index + 16);
    const offset = (receivedTotal - received.length + index).toString(16).padStart(8, "0");
    const bytes = Array.from(row, hex).join(" ").padEnd(47);
    const ascii = Array.from(row, (value) => value >= 32 && value <= 126 ? String.fromCharCode(value) : ".").join("");
    rows.push(`${offset}  ${bytes}  ${ascii}`);
  }
  element("hex-summary").textContent = `${name} · showing ${received.length} of ${receivedTotal} bytes`;
  element("hex-output").textContent = rows.join("\n");
}
function recordBytes(session: Session, bytes: Uint8Array) {
  const limit = 4096;
  const tail = bytes.subarray(Math.max(0, bytes.length - limit));
  const history = session.received.subarray(Math.max(0, session.received.length - (limit - tail.length)));
  session.received = new Uint8Array(history.length + tail.length);
  session.received.set(history);
  session.received.set(tail, history.length);
  session.receivedTotal += bytes.length;
  if (hexSession === session && !hexFrame) {
    hexFrame = requestAnimationFrame(() => {
      hexFrame = 0;
      renderHex();
    });
  }
}
element("terminal-hex").addEventListener("click", () => {
  if (!active) return;
  hexSession = active;
  renderHex();
  hexDialog.showModal();
});
hexDialog.addEventListener("close", () => { hexSession = null; });

toolsMenu.addEventListener("click", (event) => {
  if (event.target instanceof HTMLButtonElement) toolsMenu.open = false;
});
document.addEventListener("click", (event) => {
  if (event.target instanceof Node && !toolsMenu.contains(event.target)) toolsMenu.open = false;
});
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-dismiss]")) {
  button.addEventListener("click", () => element<HTMLDialogElement>(button.dataset.dismiss!).close());
}
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && toolsMenu.open) toolsMenu.open = false;
  if (((event.ctrlKey && event.shiftKey) || event.metaKey) && event.key.toLowerCase() === "f" && active
    && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    showFind();
  }
}, { capture: true });
findBar.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeFind();
});

sessionAction.addEventListener("click", () => {
  if (!active) return;
  if (active.state === "ended") {
    reconnectSession(active);
  } else {
    void disconnect(active);
  }
});
manualConnect.addEventListener("click", () => {
  if (active?.state !== "ended" || !active.usingVault) return;
  reconnectSession(active, false);
});
element("connection-defaults").addEventListener("click", () => showDialog("defaults"));
element("reset-connection-defaults").addEventListener("click", () => {
  if (submit.disabled) return;
  try {
    localStorage.removeItem(keys.defaults);
    connectionDefaults = {};
    dialog.close();
    message("Connection defaults restored.");
  } catch (error) {
    formError.textContent = errorMessage(error);
    formError.hidden = false;
  }
});
element("quick-connect").addEventListener("click", () => showDialog("quick"));
for (const id of ["add-device", "welcome-add"]) {
  element(id).addEventListener("click", () => showDialog("device"));
}
for (const id of ["dialog-close", "dialog-cancel"]) {
  element(id).addEventListener("click", () => {
    if (!submit.disabled) dialog.close();
  });
}
dialog.addEventListener("cancel", (event) => {
  if (submit.disabled) event.preventDefault();
});
removeDialog.addEventListener("cancel", (event) => {
  if (removeConfirm.disabled) event.preventDefault();
});
const savedSessions = bindSavedSessions({
  list: () => profiles,
  refresh: async () => { await refreshDevices(); },
  renameFolder: async (from, to) => setProfiles(await desktop.renameProfileFolder(from, to)),
  moveEntries: async (folders, ids, destination) => setProfiles(await desktop.moveProfileEntries(folders, ids, destination)),
  deleteFolders: async (folders, ids) => setProfiles(await desktop.deleteProfileFolders(folders, ids)),
  addDevice: (group) => showDialog("device", null, group),
  connect: connectProfiles,
  editProfiles: (targets) => {
    if (targets.length === 1) showDialog("device", targets[0]);
    else deviceManager.editProfiles(targets);
  },
  removeProfile: confirmRemoveProfile,
  exportProfiles: (targets) => saveText("profiles", buildDeviceBackup(targets, true)),
  renderDevice,
  error: () => libraryError,
});
const deviceManager = bindDeviceManager({
  tree: savedSessions.tree,
  set: (devices) => {
    setProfiles(devices);
    renderDevices();
  },
  connect: connectProfiles,
  exportDevices: (devices, redact) => desktop.saveText("profiles", buildDeviceBackup(devices, redact)),
});
function scopeSessions(scope: SendScope): Session[] {
  const open = sessions.filter((session) => session.state === "open");
  if (scope === "active") return active?.state === "open" ? [active] : [];
  if (scope === "visible") return open.filter((session) => !session.pane.hidden);
  return open;
}

function sendToScope(scope: SendScope, text: string): number {
  const targets = scopeSessions(scope);
  const bytes = new TextEncoder().encode(text);
  for (const session of targets) queueInput(session, bytes);
  return targets.length;
}

const commandWindow = bindCommandWindow({
  send: sendToScope,
  count: (scope) => scopeSessions(scope).length,
});
const commandLibrary = bindCommandLibrary(() => {
  if (active) return commandTarget(active);
  return sessions.some((session) => session.state === "open")
    ? { ready: () => true, review: (_name: string, body: string) => commandWindow.insert(body) }
    : null;
});
bindContextMenuControls();
bindSidebarLayout();
bindButtonBar({ send: sendToScope });
bindKeywordEditor();
bindKnownHosts();
element("print-transcript").addEventListener("click", () => {
  if (!active) return;
  void desktop.printTranscript(getTranscript(active.terminal))
    .then((opened) => { if (opened) message("Opened a printable transcript."); })
    .catch((error: unknown) => message(errorMessage(error)));
});
let fitFrame = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(() => fitTerminals());
}).observe(panes);

renderSessions();
void refreshDevices().then((loaded) => {
  if (loaded) restoreOpenDevices();
});
