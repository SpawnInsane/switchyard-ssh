import { isDesktop, listKnownHosts, removeKnownHost, type KnownHost } from "./desktop";

export function bindKnownHosts() {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const dialog = get<HTMLDialogElement>("known-hosts-dialog");
  const list = get("known-hosts-list");
  const search = get<HTMLInputElement>("known-hosts-search");
  const status = get("known-hosts-status");
  const reload = get<HTMLButtonElement>("known-hosts-refresh");
  let entries: KnownHost[] = [];

  function render() {
    list.replaceChildren();
    const needle = search.value.trim().toLocaleLowerCase();
    const visible = entries.filter((entry) =>
      [entry.hosts, entry.keyType, entry.fingerprint ?? ""].some((field) => field.toLocaleLowerCase().includes(needle)));
    for (const entry of visible) {
      const row = document.createElement("section");
      row.className = "known-host";
      const host = document.createElement("strong");
      host.textContent = entry.hosts;
      const detail = document.createElement("small");
      detail.textContent = `${entry.keyType} · ${entry.fingerprint ?? "unreadable key"}${entry.hashed ? " · hashed" : ""}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button small secondary";
      remove.textContent = "Remove";
      let armed = false;
      remove.addEventListener("click", async () => {
        if (!armed) {
          armed = true;
          remove.textContent = "Confirm remove";
          setTimeout(() => {
            armed = false;
            remove.textContent = "Remove";
          }, 4000);
          return;
        }
        remove.disabled = true;
        try {
          entries = await removeKnownHost(entry.line);
          status.textContent = `Removed ${entry.hosts}.`;
          render();
        } catch (error) {
          status.textContent = error instanceof Error ? error.message : String(error);
          remove.disabled = false;
        }
      });
      row.append(host, detail, remove);
      list.append(row);
    }
    if (!visible.length) {
      const empty = document.createElement("p");
      empty.className = "library-message";
      empty.textContent = entries.length ? "No matching entries." : "No known hosts yet. They are added when you accept a host key.";
      list.append(empty);
    }
  }

  async function load() {
    status.textContent = "";
    reload.disabled = true;
    try {
      entries = await listKnownHosts();
      render();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      reload.disabled = false;
    }
  }

  get("known-hosts").addEventListener("click", () => {
    search.value = "";
    dialog.showModal();
    void load();
  });
  search.addEventListener("input", render);
  reload.addEventListener("click", () => void load());
  if (!isDesktop()) {
    get("known-hosts").setAttribute("title", "Open the desktop app to manage known hosts");
  }
}
