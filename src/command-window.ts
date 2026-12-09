import { readStored } from "./workspace";

export type SendScope = "active" | "visible" | "all";

export interface CommandWindowActions {
  /** Send text to every session in the scope; returns the recipient count. */
  send(scope: SendScope, text: string): number;
  count(scope: SendScope): number;
}

const historyKey = "switchyard-command-history-v1";
const MAX_HISTORY = 50;

export function bindCommandWindow(actions: CommandWindowActions) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = get("command-panel");
  const form = get<HTMLFormElement>("command-form");
  const input = get<HTMLTextAreaElement>("command-input");
  const target = get<HTMLSelectElement>("command-target");
  const appendEnter = get<HTMLInputElement>("command-cr");
  const historyList = get("command-history");
  const status = get("command-status");
  let history = readStored<string[]>(historyKey, []);

  function persist() {
    try {
      localStorage.setItem(historyKey, JSON.stringify(history.slice(0, MAX_HISTORY)));
    } catch {
      status.textContent = "Could not save command history.";
    }
  }

  function renderHistory() {
    historyList.replaceChildren();
    for (const entry of history) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "command-history-entry";
      item.title = entry;
      item.textContent = entry.split(/\r?\n/, 1)[0].slice(0, 90) || "(blank)";
      item.addEventListener("click", () => {
        input.value = entry;
        input.focus();
      });
      historyList.append(item);
    }
    if (!history.length) {
      const empty = document.createElement("p");
      empty.className = "library-message";
      empty.textContent = "Sent commands appear here.";
      historyList.append(empty);
    }
  }

  function record(text: string) {
    history = [text, ...history.filter((entry) => entry !== text)].slice(0, MAX_HISTORY);
    persist();
    renderHistory();
  }

  function toggle(force?: boolean) {
    panel.hidden = force === undefined ? !panel.hidden : !force;
    get("command-window").setAttribute("aria-pressed", String(!panel.hidden));
    if (!panel.hidden) {
      const scope = target.value as SendScope;
      status.textContent = actions.count(scope)
        ? `${actions.count(scope)} recipient${actions.count(scope) === 1 ? "" : "s"}`
        : "Open a session to send commands.";
      input.focus();
    }
  }

  get("command-window").addEventListener("click", () => toggle());
  get("close-command-panel").addEventListener("click", () => toggle(false));
  target.addEventListener("change", () => toggle(true));
  get("command-history-clear").addEventListener("click", () => {
    history = [];
    persist();
    renderHistory();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    send();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      send();
    }
  });

  function send() {
    const text = input.value;
    if (!text.trim()) return;
    const scope = target.value as SendScope;
    const payload = appendEnter.checked ? `${text.replace(/\r?\n$/, "")}\r` : text;
    const recipients = actions.send(scope, payload);
    if (!recipients) {
      status.textContent = "No open sessions in that scope.";
      return;
    }
    record(text);
    status.textContent = `Sent to ${recipients} session${recipients === 1 ? "" : "s"}.`;
    input.value = "";
    input.focus();
  }

  return {
    toggle,
    insert(text: string) {
      toggle(true);
      input.value = text;
      input.focus();
    },
  };
}
