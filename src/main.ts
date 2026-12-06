import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import "./style.css";
import * as desktop from "./desktop";
import type { Endpoint, Profile } from "./desktop";
import { icon, type Icon } from "./icons";

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
for (const item of document.querySelectorAll<HTMLElement>("[data-icon]")) {
  item.innerHTML = icon(item.dataset.icon as Icon);
}

const devices = element("devices");
const search = element<HTMLInputElement>("device-search");
const dialog = element<HTMLDialogElement>("connection-dialog");
const removeDialog = element<HTMLDialogElement>("remove-dialog");
const form = element<HTMLFormElement>("connection-form");
const formError = element("form-error");
const submit = element<HTMLButtonElement>("dialog-submit");
const removeConfirm = element<HTMLButtonElement>("remove-confirm");
const tabs = element("tabs");
const panes = element("panes");
const status = element("status");
const statusDot = element("status-dot");
const sessionAction = element<HTMLButtonElement>("session-action");

let profiles: Profile[] = [];
let editing: Profile | null = null;
let dialogMode: "quick" | "device" = "quick";
let libraryError = "";

type SessionState = "starting" | "open" | "stopping" | "ended";
interface Session {
  endpoint: Endpoint;
  name: string;
  pane: HTMLElement;
  terminal: Terminal;
  fit: FitAddon;
  state: SessionState;
  detail: string;
  id: string | null;
  removed: boolean;
  inputQueue: Promise<void>;
}
const sessions: Session[] = [];
let active: Session | null = null;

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

function renderDevices() {
  devices.replaceChildren();
  const needle = search.value.trim().toLocaleLowerCase();
  const visible = profiles.filter((profile) =>
    [profile.name, profile.group, profile.host, profile.username].some((value) =>
      value.toLocaleLowerCase().includes(needle),
    ),
  );
  if (!visible.length) {
    const message = libraryError || (needle ? "No matching devices." : "No saved devices yet.");
    devices.append(make("p", "library-message", message));
    return;
  }

  const groups = new Map<string, Profile[]>();
  for (const profile of visible) {
    const group = profile.group || "Ungrouped";
    const entries = groups.get(group) ?? [];
    entries.push(profile);
    groups.set(group, entries);
  }
  for (const [name, entries] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const section = make("section", "device-group");
    section.append(make("h3", "group-name", name));
    for (const profile of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const row = make("div", "device");
      const connect = make("button", "device-connect");
      connect.type = "button";
      connect.title = `Connect to ${profile.name}`;
      connect.setAttribute("aria-label", connect.title);
      const emblem = make("span", "device-icon");
      emblem.innerHTML = icon("device");
      const label = make("span", "device-label");
      label.append(make("span", "device-name", profile.name), make("span", "device-address", address(profile)));
      connect.append(emblem, label);
      connect.addEventListener("click", () => openSession(profile, profile.name));
      const edit = iconButton("icon-button device-edit", "edit", `Edit ${profile.name}`);
      edit.addEventListener("click", () => showDialog("device", profile));
      row.append(connect, edit);
      section.append(row);
    }
    devices.append(section);
  }
}

function showDialog(mode: "quick" | "device", profile: Profile | null = null) {
  dialogMode = mode;
  editing = profile;
  form.reset();
  formError.hidden = true;
  const quick = mode === "quick";
  const name = element<HTMLInputElement>("name");
  element("field-name").hidden = quick;
  element("field-group").hidden = quick;
  element("delete-device").hidden = !profile;
  name.required = !quick;
  element("dialog-title").textContent = quick ? "Quick connect" : profile ? "Edit device" : "Add device";
  submit.textContent = quick ? "Connect" : "Save device";
  if (profile) {
    for (const key of ["name", "host", "username", "port", "group"] as const) {
      const field = form.elements.namedItem(key) as HTMLInputElement;
      field.value = String(profile[key] ?? "");
    }
  }
  dialog.showModal();
  element<HTMLInputElement>(quick ? "host" : "name").focus();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const fields = new FormData(form);
  const value = (key: string) => String(fields.get(key) ?? "").trim();
  const endpoint = {
    host: value("host"),
    username: value("username"),
    port: value("port") ? Number(value("port")) : null,
  };
  if (dialogMode === "quick") {
    dialog.close();
    openSession(endpoint, endpoint.host || "SSH session");
    return;
  }

  submit.disabled = true;
  formError.hidden = true;
  try {
    profiles = await desktop.saveProfile(editing?.id ?? null, { ...endpoint, name: value("name"), group: value("group") });
    libraryError = "";
    dialog.close();
    renderDevices();
  } catch (error) {
    formError.textContent = errorMessage(error);
    formError.hidden = false;
  } finally {
    submit.disabled = false;
  }
});

element("delete-device").addEventListener("click", () => {
  if (!editing) return;
  element("remove-description").textContent = `Remove ${editing.name} from the device library?`;
  removeDialog.showModal();
  element("remove-cancel").focus();
});
element("remove-cancel").addEventListener("click", () => removeDialog.close());
removeConfirm.addEventListener("click", async () => {
  if (!editing) return;
  removeConfirm.disabled = true;
  try {
    profiles = await desktop.deleteProfile(editing.id);
    libraryError = "";
    removeDialog.close();
    dialog.close();
    renderDevices();
  } catch (error) {
    removeDialog.close();
    formError.textContent = errorMessage(error);
    formError.hidden = false;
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

function terminalSize(session: Session) {
  return { cols: session.terminal.cols, rows: session.terminal.rows };
}

function renderSessionStatus() {
  const count = sessions.filter((session) => session.state === "open").length;
  element("session-count").textContent = `${count} open ${count === 1 ? "session" : "sessions"}`;
  statusDot.dataset.state = active?.state ?? "ready";
  status.textContent = active
    ? `${active.detail} · ${address(active.endpoint)}`
    : "Ready";
  sessionAction.hidden = !active || active.state === "starting" || active.state === "stopping";
  sessionAction.textContent = active?.state === "ended" ? "Reconnect" : "Disconnect";
}

function renderSessions() {
  element("tab-bar").hidden = sessions.length === 0;
  element("welcome").hidden = sessions.length > 0;
  tabs.replaceChildren();
  for (const session of sessions) {
    const selected = session === active;
    session.pane.hidden = !selected;
    const tab = make("div", `tab${selected ? " selected" : ""}`);
    const select = make("button", "tab-select");
    select.type = "button";
    select.title = address(session.endpoint);
    select.setAttribute("aria-pressed", String(selected));
    const marker = make("span", "tab-marker");
    marker.dataset.state = session.state;
    select.append(marker, make("span", "tab-name", session.name));
    select.addEventListener("click", () => {
      active = session;
      renderSessions();
      fitActive(true);
    });
    const close = iconButton("icon-button tab-close", "close", `Close ${session.name}`);
    close.addEventListener("click", () => void removeSession(session));
    tab.append(select, close);
    tabs.append(tab);
  }
  renderSessionStatus();
}

function fitActive(focus = false) {
  if (!active || active.pane.hidden) return;
  active.fit.fit();
  if (focus) active.terminal.focus();
}

function queueInput(session: Session, bytes: Uint8Array) {
  const id = session.id;
  if (!id || session.state !== "open") return;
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

function openSession(endpoint: Endpoint, name: string) {
  const terminal = new Terminal({
    theme: colors,
    fontFamily: '"Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace',
    fontSize: 14,
    lineHeight: 1.24,
    cursorBlink: true,
    cursorStyle: "bar",
    scrollback: 5000,
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  // Keep URLs received from SSH hosts as terminal text.
  terminal.parser.registerOscHandler(8, () => true);
  const pane = make("div", "terminal-pane");
  panes.append(pane);
  const session: Session = {
    endpoint, name, pane, terminal, fit, state: "starting", detail: "Starting SSH",
    id: null, removed: false, inputQueue: Promise.resolve(),
  };
  sessions.push(session);
  active = session;
  renderSessions();
  terminal.open(pane);
  fitActive(true);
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

  void desktop.startSession(endpoint, terminalSize(session), (event) => {
    if (session.removed) return;
    if (event.type === "output") {
      terminal.write(Uint8Array.from(atob(event.data), (byte) => byte.charCodeAt(0)));
    } else {
      endSession(session, session.state === "stopping"
        ? "Disconnected"
        : `SSH session ended (${event.status})`);
    }
  }).then((id) => {
    if (session.removed) {
      void desktop.closeSession(id).catch((error: unknown) => console.error(error));
      return;
    }
    if (session.state === "ended") return;
    session.id = id;
    session.state = "open";
    session.detail = "SSH session open";
    renderSessions();
    void desktop.resizeSession(id, terminalSize(session)).catch((error: unknown) => {
      if (session.state === "open" && !session.removed) {
        session.detail = errorMessage(error);
        renderSessionStatus();
      }
    });
  }).catch((error: unknown) => {
    if (!session.removed) endSession(session, errorMessage(error));
  });
}

function endSession(session: Session, detail: string) {
  if (session.state === "ended") return;
  session.state = "ended";
  session.id = null;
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
  session.removed = true;
  const index = sessions.indexOf(session);
  sessions.splice(index, 1);
  if (active === session) active = sessions[Math.min(index, sessions.length - 1)] ?? null;
  session.terminal.dispose();
  session.pane.remove();
  renderSessions();
  fitActive(true);
  if (session.id) {
    try {
      await desktop.closeSession(session.id);
    } catch (error) {
      status.textContent = errorMessage(error);
    }
  }
}

sessionAction.addEventListener("click", () => {
  if (!active) return;
  if (active.state === "ended") {
    const { endpoint, name } = active;
    void removeSession(active);
    openSession(endpoint, name);
  } else {
    void disconnect(active);
  }
});
for (const id of ["quick-connect", "header-connect", "tab-connect", "welcome-connect"]) {
  element(id).addEventListener("click", () => showDialog("quick"));
}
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
search.addEventListener("input", renderDevices);
let fitFrame = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(() => fitActive());
}).observe(panes);

renderSessions();
void desktop.listProfiles().then((result) => {
  profiles = result;
  renderDevices();
}).catch((error: unknown) => {
  libraryError = errorMessage(error);
  renderDevices();
});
