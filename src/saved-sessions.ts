import {
  deviceFolders, devicesIn, folderPath, orderedEntries, withinFolder,
  type DeviceFolder, type DeviceLibraryState, type DeviceSort,
} from "./device-library";
import type { Profile } from "./desktop";
import { icon, type Icon } from "./icons";
import { keys, readStored } from "./workspace";

interface SavedSessionActions {
  list(): Profile[];
  refresh(): Promise<void>;
  renameFolder(from: string, to: string): Promise<void>;
  addDevice(group: string): void;
  connect(profiles: Profile[]): void;
  renderDevice(profile: Profile): HTMLElement;
  error(): string;
}

export function bindSavedSessions(actions: SavedSessionActions) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const listing = get("devices");
  const search = get<HTMLInputElement>("device-search");
  const sorting = get<HTMLSelectElement>("device-sort");
  const refresh = get<HTMLButtonElement>("refresh-devices");
  const menu = get<HTMLDialogElement>("device-folder-actions");
  const formDialog = get<HTMLDialogElement>("device-folder-dialog");
  const form = get<HTMLFormElement>("device-folder-form");
  const name = get<HTMLInputElement>("device-folder-name");
  const save = get<HTMLButtonElement>("save-device-folder");
  const formError = get("device-folder-error");
  const menuError = get("device-folder-actions-error");
  const connect = get<HTMLButtonElement>("connect-device-folder");
  const remove = get<HTMLButtonElement>("remove-device-folder");

  const state = readStored<DeviceLibraryState>(keys.deviceLibrary, {
    folders: [], collapsed: [], sort: "alphabetical", order: {},
  });
  const collapsed = new Set(state.collapsed);
  let menuPath = "";
  let parentPath = "";
  let renamePath = "";

  function persist() {
    state.collapsed = [...collapsed];
    localStorage.setItem(keys.deviceLibrary, JSON.stringify(state));
  }

  function tree(query: string) {
    function sort(folder: DeviceFolder) {
      const key = `/${folder.path}`;
      folder.devices = orderedEntries(folder.devices, (device) => `device:${device.id}`, state, key);
      const children = orderedEntries(folder.folders.values(), (child) => `folder:${child.path}`, state, key);
      folder.folders = new Map(children.map((child) => [child.name, child]));
      for (const child of children) sort(child);
    }
    const root = deviceFolders(actions.list(), state.folders, query);
    sort(root);
    return root;
  }

  function findFolder(path: string) {
    let folder: DeviceFolder | undefined = tree("");
    for (const part of folderPath(path)) folder = folder?.folders.get(part);
    return folder;
  }

  function button(glyph: Icon, label: string) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "icon-button device-edit";
    node.title = label;
    node.setAttribute("aria-label", label);
    node.innerHTML = icon(glyph);
    return node;
  }

  function reorderControls(ids: string[], index: number, parent: string, label: string) {
    const controls = document.createElement("span");
    controls.className = "device-reorder";
    const id = ids[index];
    for (const [offset, glyph] of [[-1, "up"], [1, "down"]] as const) {
      const move = button(glyph, `Move ${label} ${glyph}`);
      move.disabled = index + offset < 0 || index + offset >= ids.length;
      move.dataset.orderItem = id;
      move.dataset.direction = glyph;
      move.addEventListener("click", () => {
        const next = [...ids];
        [next[index], next[index + offset]] = [next[index + offset], next[index]];
        // Keep the order of the other entry type within this folder.
        const orderKey = `/${parent}`;
        const siblings = new Set(ids);
        state.order[orderKey] = [...(state.order[orderKey] ?? []).filter((key) => !siblings.has(key)), ...next];
        persist();
        render();
        const candidates = [...listing.querySelectorAll<HTMLButtonElement>("button[data-order-item]:enabled")]
          .filter((candidate) => candidate.dataset.orderItem === id);
        (candidates.find((candidate) => candidate.dataset.direction === glyph) ?? candidates[0])?.focus();
      });
      controls.append(move);
    }
    return controls;
  }

  function showError(node: HTMLElement, error: unknown = "") {
    node.textContent = error instanceof Error ? error.message : String(error);
    node.hidden = !node.textContent;
  }

  function render() {
    const root = tree(search.value);
    const searching = Boolean(search.value.trim());
    const reordering = state.sort === "manual" && !searching;
    listing.replaceChildren();
    if (!root.devices.length && !root.folders.size) {
      const message = document.createElement("p");
      message.className = "library-message";
      message.textContent = actions.error() || (searching ? "No matching devices or folders." : "No saved devices yet.");
      listing.append(message);
      return;
    }

    function renderContents(folder: DeviceFolder, container: HTMLElement) {
      const devices = folder.devices;
      const deviceIDs = devices.map(({ id }) => `device:${id}`);
      for (const [index, profile] of devices.entries()) {
        const row = actions.renderDevice(profile);
        if (reordering && devices.length > 1) row.append(reorderControls(deviceIDs, index, folder.path, profile.name));
        container.append(row);
      }
      const folders = [...folder.folders.values()];
      const folderIDs = folders.map(({ path }) => `folder:${path}`);
      for (const [index, child] of folders.entries()) {
        const section = document.createElement("section");
        section.className = "device-group";
        const header = document.createElement("div");
        header.className = "device-folder-header";
        const toggle = document.createElement("button");
        toggle.className = "folder-toggle";
        toggle.type = "button";
        toggle.title = child.path;
        const arrow = document.createElement("span");
        arrow.className = "folder-arrow";
        arrow.innerHTML = icon("chevron");
        toggle.append(arrow, child.name);
        const content = document.createElement("div");
        content.className = "folder-content";
        content.hidden = !searching && collapsed.has(child.path);
        toggle.setAttribute("aria-expanded", String(!content.hidden));
        toggle.addEventListener("click", () => {
          content.hidden = !content.hidden;
          toggle.setAttribute("aria-expanded", String(!content.hidden));
          if (!searching) {
            if (content.hidden) collapsed.add(child.path);
            else collapsed.delete(child.path);
            persist();
          }
        });
        const options = button("more", `Actions for ${child.path}`);
        options.addEventListener("click", () => openMenu(child.path));
        header.append(toggle);
        if (reordering && folders.length > 1) header.append(reorderControls(folderIDs, index, folder.path, child.name));
        header.append(options);
        renderContents(child, content);
        section.append(header, content);
        container.append(section);
      }
    }

    renderContents(root, listing);
  }

  function openMenu(path: string) {
    const folder = findFolder(path);
    if (!folder) return;
    menuPath = path;
    get("device-folder-actions-title").textContent = folder.name;
    const count = devicesIn(folder).length;
    connect.textContent = count ? `Connect all (${count})` : "Connect all";
    connect.disabled = count === 0;
    remove.disabled = count > 0 || folder.folders.size > 0;
    showError(menuError);
    menu.showModal();
  }

  function openForm(parent: string, current = "") {
    parentPath = parent;
    renamePath = current;
    name.value = folderPath(current).at(-1) ?? "";
    get("device-folder-title").textContent = current ? "Rename folder" : "New folder";
    showError(formError);
    formDialog.showModal();
    name.select();
  }

  function renameMetadata(from: string, to: string) {
    const remap = (path: string) => withinFolder(path, from) ? to + path.slice(from.length) : path;
    state.folders = state.folders.map(remap);
    const paths = [...collapsed].map(remap);
    collapsed.clear();
    for (const path of paths) collapsed.add(path);
    state.order = Object.fromEntries(Object.entries(state.order).map(([key, entries]) => [
      `/${remap(key.slice(1))}`,
      entries.map((entry) => entry.startsWith("folder:") ? `folder:${remap(entry.slice(7))}` : entry),
    ]));
  }

  sorting.value = state.sort;
  sorting.addEventListener("change", () => {
    state.sort = sorting.value as DeviceSort;
    persist();
    render();
  });
  search.addEventListener("input", render);
  refresh.addEventListener("click", async () => {
    refresh.disabled = true;
    try {
      await actions.refresh();
    } finally {
      refresh.disabled = false;
    }
  });
  get("add-device-folder").addEventListener("click", () => openForm(""));
  connect.addEventListener("click", () => {
    const folder = findFolder(menuPath);
    if (!folder) return;
    try {
      actions.connect(devicesIn(folder));
      menu.close();
    } catch (error) {
      showError(menuError, error);
    }
  });
  get("add-device-in-folder").addEventListener("click", () => {
    menu.close();
    actions.addDevice(menuPath);
  });
  get("add-device-subfolder").addEventListener("click", () => {
    menu.close();
    openForm(menuPath);
  });
  get("rename-device-folder").addEventListener("click", () => {
    menu.close();
    openForm(folderPath(menuPath).slice(0, -1).join("/"), menuPath);
  });
  remove.addEventListener("click", () => {
    const folder = findFolder(menuPath);
    if (!folder || folder.devices.length || folder.folders.size) return;
    state.folders = state.folders.filter((path) => path !== menuPath);
    collapsed.delete(menuPath);
    delete state.order[`/${menuPath}`];
    const parent = `/${folderPath(menuPath).slice(0, -1).join("/")}`;
    state.order[parent] = (state.order[parent] ?? []).filter((entry) => entry !== `folder:${menuPath}`);
    persist();
    menu.close();
    render();
  });

  formDialog.addEventListener("cancel", (event) => {
    if (save.disabled) event.preventDefault();
  });
  get("cancel-device-folder").addEventListener("click", () => {
    if (!save.disabled) formDialog.close();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    const label = name.value.trim();
    const path = parentPath ? `${parentPath}/${label}` : label;
    if (!label || /[/\p{Cc}]/u.test(label) || [...path].length > 60) {
      showError(formError, "Enter a name without slashes or control characters. The full path can be up to 60 characters.");
      return;
    }
    if (path === renamePath) {
      formDialog.close();
      return;
    }
    if (findFolder(path)) {
      showError(formError, "A folder already exists at that path.");
      return;
    }
    save.disabled = true;
    showError(formError);
    try {
      if (renamePath) {
        await actions.renameFolder(renamePath, path);
        renameMetadata(renamePath, path);
      } else {
        state.folders.push(path);
      }
      for (const part of folderPath(parentPath).map((_, index, parts) => parts.slice(0, index + 1).join("/"))) {
        collapsed.delete(part);
      }
      persist();
      search.value = "";
      formDialog.close();
      render();
    } catch (error) {
      showError(formError, error);
    } finally {
      save.disabled = false;
    }
  });

  return { render, tree };
}
