import { deleteCredential, isDesktop, listCredentials, saveCredential } from "./desktop";
import type { Credential } from "./desktop";

/** Logins the shared vault lists: a session login never appears there. */
export function vaultLogins(credentials: Credential[]): Credential[] {
  return credentials.filter(({ scope }) => scope !== "session");
}

/** Options for a device's login picker: every shared login plus the one that
 * device already uses, even when it belongs to its session. */
export function pickerLogins(
  credentials: Credential[],
  selected: string | null,
): { credential: Credential; label: string }[] {
  return credentials
    .filter(({ id, scope }) => scope !== "session" || id === selected)
    .map((credential) => {
      const label = credential.username
        ? `${credential.name} · ${credential.username}`
        : credential.name;
      return {
        credential,
        label: credential.scope === "session" ? `${label} (this session)` : label,
      };
    });
}

export function bindCredentialVault() {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const vault = get<HTMLDialogElement>("vault-dialog");
  const editor = get<HTMLDialogElement>("credential-editor");
  const removal = get<HTMLDialogElement>("remove-credential");
  const form = get<HTMLFormElement>("credential-form");
  const search = get<HTMLInputElement>("vault-search");
  const password = get<HTMLInputElement>("credential-password");
  const create = get<HTMLButtonElement>("new-credential");
  const save = get<HTMLButtonElement>("save-credential");
  const remove = get<HTMLButtonElement>("confirm-remove-credential");
  const entries = get("vault-entries");
  const status = get("vault-status");
  const picker = get<HTMLSelectElement>("device-credential");
  let credentials: Credential[] = [];
  let editing: string | null = null;
  let removing: string | null = null;

  function error(element: HTMLElement, reason: unknown = "") {
    element.textContent = reason instanceof Error ? reason.message : String(reason);
    element.hidden = !element.textContent;
  }

  function fillPicker(selected: string | null) {
    picker.replaceChildren(new Option("Use OpenSSH authentication", ""));
    const options = pickerLogins(credentials, selected);
    for (const { credential, label } of options) {
      picker.add(new Option(label, credential.id));
    }
    if (selected && !options.some(({ credential }) => credential.id === selected)) {
      picker.add(new Option("Saved login unavailable", selected));
    }
    picker.value = selected ?? "";
  }

  async function refresh() {
    credentials = (await listCredentials()).sort((a, b) => a.name.localeCompare(b.name));
    fillPicker(picker.value);
  }

  function render() {
    entries.replaceChildren();
    const query = search.value.trim().toLocaleLowerCase();
    const list = vaultLogins(credentials).filter(({ name, username }) =>
      [name, username].some((field) => field.toLocaleLowerCase().includes(query)),
    );
    for (const item of list) {
      const { id, name, username } = item;
      const row = document.createElement("section");
      row.className = "saved-command";
      const title = document.createElement("strong");
      title.textContent = name;
      const user = document.createElement("small");
      user.textContent = username || "Uses the device username";
      const actions = document.createElement("div");
      actions.className = "inline-controls";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "button small secondary";
      edit.textContent = "Edit";
      edit.setAttribute("aria-label", `Edit ${name}`);
      edit.addEventListener("click", () => showEditor(item));
      const discard = document.createElement("button");
      discard.type = "button";
      discard.className = "button small secondary";
      discard.textContent = "Remove";
      discard.setAttribute("aria-label", `Remove ${name}`);
      discard.addEventListener("click", () => {
        removing = id;
        get("remove-credential-name").textContent = name;
        error(get("remove-credential-error"));
        removal.showModal();
      });
      actions.append(edit, discard);
      row.append(title, user, actions);
      entries.append(row);
    }
    if (!list.length) entries.textContent = query ? "No matching logins." : "No saved logins yet.";
  }

  function showEditor(item?: Credential) {
    form.reset();
    editing = item?.id ?? null;
    get("credential-editor-title").textContent = item ? "Edit saved login" : "New login";
    const name = get<HTMLInputElement>("credential-name");
    name.value = item?.name ?? "";
    (form.elements.namedItem("username") as HTMLInputElement).value = item?.username ?? "";
    password.required = !item;
    password.placeholder = item ? "Leave blank to keep the saved password" : "";
    error(get("credential-error"));
    editor.showModal();
    name.focus();
  }

  get("credential-vault").addEventListener("click", () => {
    search.value = "";
    status.textContent = "";
    create.disabled = !isDesktop();
    render();
    vault.showModal();
    search.focus();
    if (!isDesktop()) {
      status.textContent = "Open the desktop app to use the system credential store.";
      return;
    }
    void refresh().then(render).catch((reason: unknown) => {
      status.textContent = reason instanceof Error ? reason.message : String(reason);
    });
  });
  search.addEventListener("input", render);
  create.addEventListener("click", () => showEditor());
  get("cancel-credential").addEventListener("click", () => {
    if (!save.disabled) editor.close();
  });
  editor.addEventListener("cancel", (event) => {
    if (save.disabled) event.preventDefault();
  });
  editor.addEventListener("close", () => { password.value = ""; });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    error(get("credential-error"));
    const name = get<HTMLInputElement>("credential-name").value;
    const username = (form.elements.namedItem("username") as HTMLInputElement).value;
    try {
      const operation = saveCredential(editing, { name, username, password: password.value || null });
      password.value = "";
      credentials = await operation;
      fillPicker(picker.value);
      render();
      status.textContent = "Login saved.";
      editor.close();
    } catch (reason) {
      error(get("credential-error"), reason);
    } finally {
      save.disabled = false;
    }
  });

  get("cancel-remove-credential").addEventListener("click", () => {
    if (!remove.disabled) removal.close();
  });
  removal.addEventListener("cancel", (event) => {
    if (remove.disabled) event.preventDefault();
  });
  remove.addEventListener("click", async () => {
    if (!removing || remove.disabled) return;
    remove.disabled = true;
    try {
      credentials = await deleteCredential(removing);
      fillPicker(picker.value);
      render();
      status.textContent = "Login removed.";
      removal.close();
    } catch (reason) {
      error(get("remove-credential-error"), reason);
    } finally {
      remove.disabled = false;
    }
  });

  return {
    showForDevice(id: string | null) {
      fillPicker(id);
      void refresh().catch(() => {});
    },
  };
}
