import { readStored } from "./workspace";
import { saveText } from "./desktop";

interface SavedCommand {
  id: string;
  name: string;
  folder: string;
  body: string;
}

const key = "switchyard-commands-v1";
const validBody = (body: string) => Boolean(body.trim()) && body.length <= 12000
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(body);

const commandId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

function readBackup(text: string): Omit<SavedCommand, "id">[] {
  const data: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (typeof data !== "object" || !data || !("version" in data) || data.version !== 1
    || !("commands" in data) || !Array.isArray(data.commands) || data.commands.length > 1000) {
    throw new Error("Choose a Switchyard command backup with version 1 and up to 1,000 entries.");
  }
  return data.commands.map((item: unknown) => {
    if (typeof item !== "object" || !item || !("name" in item) || typeof item.name !== "string"
      || !("folder" in item) || typeof item.folder !== "string" || !("body" in item) || typeof item.body !== "string"
      || !item.name.trim() || item.name.length > 80 || item.folder.length > 60 || !validBody(item.body)) {
      throw new Error("The backup contains an invalid command entry.");
    }
    return { name: item.name.trim(), folder: item.folder.trim(), body: item.body };
  });
}

export function bindCommandLibrary(review: (name: string, body: string) => void, canReview: () => boolean) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const library = get<HTMLDialogElement>("commands-dialog");
  const editor = get<HTMLDialogElement>("command-editor");
  const removal = get<HTMLDialogElement>("remove-command");
  const form = get<HTMLFormElement>("command-form");
  const filter = get<HTMLInputElement>("command-filter");
  const list = get("saved-commands");
  const hint = get("command-library-status");
  const error = get("command-editor-error");
  let saved = readStored<SavedCommand[]>(key, []);
  let editing: SavedCommand | null = null;
  let removing: SavedCommand | null = null;

  function write(next: SavedCommand[]) {
    localStorage.setItem(key, JSON.stringify(next));
    saved = next;
  }

  function button(label: string, effect: () => void) {
    const result = document.createElement("button");
    result.type = "button";
    result.className = "button small secondary";
    result.textContent = label;
    result.addEventListener("click", effect);
    return result;
  }

  function showEditor(command: SavedCommand | null) {
    editing = command;
    form.reset();
    error.hidden = true;
    get("command-editor-title").textContent = command ? "Edit command" : "New command";
    if (command) {
      for (const name of ["name", "folder", "body"] as const) {
        (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement).value = command[name];
      }
    }
    editor.showModal();
    get("command-name").focus();
  }

  function render() {
    list.replaceChildren();
    const needle = filter.value.trim().toLocaleLowerCase();
    const visible = saved.filter(({ name, folder }) => [name, folder].some((part) => part.toLocaleLowerCase().includes(needle)))
      .sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
    for (const command of visible) {
      const row = document.createElement("section");
      row.className = "saved-command";
      const title = document.createElement("strong");
      title.textContent = command.name;
      const folder = document.createElement("small");
      folder.textContent = command.folder;
      const actions = document.createElement("div");
      actions.className = "inline-controls";
      const preview = button("Review", () => {
        if (!canReview()) {
          hint.textContent = "Open a terminal session to review a saved command.";
          return;
        }
        library.close();
        review(command.name, command.body);
      });
      const edit = button("Edit", () => showEditor(command));
      const remove = button("Remove", () => {
        removing = command;
        get("remove-command-name").textContent = command.name;
        removal.showModal();
      });
      preview.setAttribute("aria-label", `Review ${command.name}`);
      edit.setAttribute("aria-label", `Edit ${command.name}`);
      remove.setAttribute("aria-label", `Remove ${command.name}`);
      actions.append(preview, edit, remove);
      row.append(title, folder, actions);
      list.append(row);
    }
    if (!visible.length) list.textContent = needle ? "No matching commands." : "No saved commands yet.";
  }

  get("command-library").addEventListener("click", () => {
    filter.value = "";
    hint.textContent = "";
    render();
    library.showModal();
    filter.focus();
  });
  filter.addEventListener("input", render);
  get("new-command").addEventListener("click", () => showEditor(null));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const fields = new FormData(form);
    const name = String(fields.get("name") ?? "").trim();
    const folder = String(fields.get("folder") ?? "").trim();
    const body = String(fields.get("body") ?? "");
    if (!name || !validBody(body)) {
      error.textContent = "Enter a name and command text without hidden control characters.";
      error.hidden = false;
      return;
    }
    const id = editing?.id ?? commandId();
    const command = { id, name, folder, body };
    try {
      write(editing ? saved.map((entry) => entry.id === id ? command : entry) : [...saved, command]);
      editor.close();
      filter.value = "";
      hint.textContent = "Command saved.";
      render();
    } catch {
      error.textContent = "Could not save this command to local storage.";
      error.hidden = false;
    }
  });
  get("confirm-remove-command").addEventListener("click", () => {
    if (!removing) return;
    try {
      write(saved.filter(({ id }) => id !== removing?.id));
      hint.textContent = "Command removed.";
      render();
    } catch {
      hint.textContent = "Could not update local command storage.";
    } finally {
      removal.close();
      removing = null;
    }
  });
  const importFile = get<HTMLInputElement>("command-import-file");
  get("import-commands").addEventListener("click", () => importFile.click());
  importFile.addEventListener("change", async () => {
    const file = importFile.files?.[0];
    importFile.value = "";
    if (!file) return;
    try {
      if (file.size > 4 * 1024 * 1024) throw new Error("Choose a command backup no larger than 4 MB.");
      const next = [...saved];
      for (const entry of readBackup(await file.text())) {
        if (!next.some(({ name, folder, body }) => name === entry.name && folder === entry.folder && body === entry.body)) {
          next.push({ ...entry, id: commandId() });
        }
      }
      const count = next.length - saved.length;
      write(next);
      filter.value = "";
      hint.textContent = `Imported ${count} ${count === 1 ? "command" : "commands"}.`;
      render();
    } catch (failure) {
      hint.textContent = failure instanceof Error ? failure.message : "Could not import commands.";
    }
  });
  get("export-commands").addEventListener("click", async () => {
    try {
      const data = JSON.stringify({
        version: 1,
        commands: saved.map(({ name, folder, body }) => ({ name, folder, body })),
      }, null, 2);
      if (await saveText("commands", data)) hint.textContent = "Command backup saved.";
    } catch (failure) {
      hint.textContent = failure instanceof Error ? failure.message : String(failure);
    }
  });
}
