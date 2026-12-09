import { readStored } from "./workspace";
import type { SendScope } from "./command-window";

export interface UserButton {
  id: string;
  label: string;
  payload: string;
  sendEnter: boolean;
  scope: SendScope;
}

export interface ButtonBarActions {
  send(scope: SendScope, text: string): number;
}

const storageKey = "switchyard-button-bar-v1";

const readButtons = () => readStored<UserButton[]>(storageKey, []).filter((button) =>
  button && typeof button.label === "string" && typeof button.payload === "string");

export function bindButtonBar(actions: ButtonBarActions) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const bar = get("button-bar");
  const dialog = get<HTMLDialogElement>("button-editor");
  const list = get("user-buttons");
  const form = get<HTMLFormElement>("button-form");
  const label = get<HTMLInputElement>("button-label");
  const payload = get<HTMLTextAreaElement>("button-payload");
  const sendEnter = get<HTMLInputElement>("button-enter");
  const scope = get<HTMLSelectElement>("button-scope");
  const error = get("button-error");
  const status = get("button-status");
  let buttons = readButtons();
  let editing: string | null = null;

  function persist() {
    localStorage.setItem(storageKey, JSON.stringify(buttons));
  }

  function showError(text = "") {
    error.textContent = text;
    error.hidden = !text;
  }

  function renderBar() {
    bar.replaceChildren();
    bar.hidden = false;
    for (const button of buttons) {
      const node = document.createElement("button");
      node.type = "button";
      node.className = "button small secondary button-bar-item";
      node.textContent = button.label;
      node.title = button.payload.split(/\r?\n/, 1)[0];
      node.addEventListener("click", () => {
        const text = button.sendEnter ? `${button.payload}\r` : button.payload;
        const recipients = actions.send(button.scope, text);
        status.textContent = recipients
          ? `${button.label} → ${recipients} session${recipients === 1 ? "" : "s"}`
          : "Open a session first.";
      });
      bar.append(node);
    }
    const manage = document.createElement("button");
    manage.type = "button";
    manage.className = "button small secondary button-bar-manage";
    manage.textContent = buttons.length ? "Edit buttons" : "Add buttons";
    manage.addEventListener("click", () => {
      clear();
      renderList();
      dialog.showModal();
    });
    bar.append(manage);
  }

  function renderList() {
    list.replaceChildren();
    for (const button of buttons) {
      const row = document.createElement("section");
      row.className = "user-button-row";
      const name = document.createElement("strong");
      name.textContent = button.label;
      const detail = document.createElement("small");
      detail.textContent = `${button.scope === "active" ? "Active session" : button.scope === "visible" ? "Visible sessions" : "All sessions"}${button.sendEnter ? " · Enter" : ""}`;
      const actionsCell = document.createElement("div");
      actionsCell.className = "inline-controls";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "button small secondary";
      edit.textContent = "Edit";
      edit.addEventListener("click", () => load(button));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button small secondary";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        buttons = buttons.filter((entry) => entry.id !== button.id);
        persist();
        if (editing === button.id) clear();
        renderList();
        renderBar();
      });
      actionsCell.append(edit, remove);
      row.append(name, detail, actionsCell);
      list.append(row);
    }
    if (!buttons.length) {
      const empty = document.createElement("p");
      empty.className = "library-message";
      empty.textContent = "No buttons yet.";
      list.append(empty);
    }
  }

  function clear() {
    editing = null;
    form.reset();
    scope.value = "active";
    sendEnter.checked = true;
    get("button-form-title").textContent = "New button";
    showError();
  }

  function load(button: UserButton) {
    editing = button.id;
    label.value = button.label;
    payload.value = button.payload;
    sendEnter.checked = button.sendEnter;
    scope.value = button.scope;
    get("button-form-title").textContent = `Edit ${button.label}`;
    showError();
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = label.value.trim();
    if (!name || name.length > 40) {
      showError("Enter a button label of up to 40 characters.");
      return;
    }
    if (!payload.value.trim()) {
      showError("Enter the text this button sends.");
      return;
    }
    if (payload.value.length > 12_000) {
      showError("Buttons can send up to 12,000 characters.");
      return;
    }
    const button: UserButton = {
      id: editing ?? crypto.randomUUID(),
      label: name,
      payload: payload.value,
      sendEnter: sendEnter.checked,
      scope: scope.value as SendScope,
    };
    buttons = editing
      ? buttons.map((entry) => entry.id === editing ? button : entry)
      : [...buttons, button];
    persist();
    clear();
    renderList();
    renderBar();
  });

  get("new-user-button").addEventListener("click", clear);
  renderBar();
  return { renderBar };
}
