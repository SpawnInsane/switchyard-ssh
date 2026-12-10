import { bindContextMenu, openContextMenu, type ContextAction } from "./context-menu";
import {
  deviceFolders, devicesIn, folderPath, folderPaths, orderedEntries, outermostFolders, withinFolder,
  type DeviceFolder, type DeviceLibraryState,
} from "./device-library";
import type { Profile } from "./desktop";
import { icon, type Icon } from "./icons";
import { keys, readStored } from "./workspace";

interface SavedSessionActions {
  list(): Profile[];
  refresh(): Promise<void>;
  renameFolder(from: string, to: string): Promise<void>;
  moveEntries(folders: string[], ids: string[], destination: string): Promise<void>;
  deleteFolders(folders: string[], ids: string[]): Promise<void>;
  addDevice(group: string): void;
  connect(profiles: Profile[], kind?: "ssh" | "sftp"): void;
  editProfiles(profiles: Profile[]): void;
  removeProfile(profile: Profile): void;
  exportProfiles(profiles: Profile[]): Promise<void>;
  renderDevice(profile: Profile): HTMLElement;
  error(): string;
}

interface SessionEntry {
  key: string;
  parent: string;
  path?: string;
  row: HTMLElement;
  button: HTMLButtonElement;
}

type DropTarget = { parent: string } | { nextTo: SessionEntry; after: boolean };

export function bindSavedSessions(actions: SavedSessionActions) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const listing = get("devices");
  const toolbar = get("session-library-toolbar");
  const moveError = get("session-move-error");
  const search = get<HTMLInputElement>("device-search");
  const refresh = get<HTMLButtonElement>("refresh-devices");
  const expandAll = get<HTMLButtonElement>("expand-all-folders");
  const collapseAll = get<HTMLButtonElement>("collapse-all-folders");
  const formDialog = get<HTMLDialogElement>("device-folder-dialog");
  const form = get<HTMLFormElement>("device-folder-form");
  const name = get<HTMLInputElement>("device-folder-name");
  const destination = get<HTMLSelectElement>("device-folder-parent");
  const deleteDialog = get<HTMLDialogElement>("delete-folder-dialog");
  const deleteError = get("delete-folder-error");
  const confirmDelete = get<HTMLButtonElement>("confirm-delete-folder");
  const save = get<HTMLButtonElement>("save-device-folder");
  const formError = get("device-folder-error");

  const state = readStored<DeviceLibraryState>(keys.deviceLibrary, {
    folders: [], collapsed: [], order: {},
  });
  const collapsed = new Set(state.collapsed);
  let parentPath = "";
  let renamePath = "";
  let moving = false;
  let movingSelection: SessionEntry[] = [];
  let cutPath = "";
  let deletion: { folders: string[]; ids: string[] } | null = null;
  const entries = new Map<string, SessionEntry>();
  const selection = new Set<string>();
  let anchor: string | null = null;
  let dragged: SessionEntry[] = [];
  let dropMarker: HTMLElement | null = null;
  let dropInProgress = false;

  function parentOf(path: string) {
    return folderPath(path).slice(0, -1).join("/");
  }

  function rememberFolder(path: string) {
    if (path && !state.folders.includes(path)) state.folders.push(path);
  }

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

  function moveEntry(entry: SessionEntry, offset: -1 | 1) {
    const siblings = [...entries.values()].filter((item) =>
      item.parent === entry.parent && Boolean(item.path) === Boolean(entry.path));
    const index = siblings.indexOf(entry);
    if (index === -1) return;
    const target = siblings[index + offset];
    if (!target) return;
    reorderDrop([entry], { nextTo: target, after: offset > 0 });
    persist();
    render();
    entries.get(entry.key)?.button.focus();
  }

  /** Opens or closes every folder and subfolder at once. */
  function setAllFolders(open: boolean) {
    const paths = folderPaths(tree(""));
    if (open) for (const path of paths) collapsed.delete(path);
    else for (const path of paths) collapsed.add(path);
    persist();
    render();
  }

  /** Opens or closes one folder from the context menu. */
  function toggleFolderEntry(path: string) {
    if (collapsed.has(path)) collapsed.delete(path);
    else collapsed.add(path);
    persist();
    render();
    entries.get(`folder:${path}`)?.button.focus();
  }

  function showError(node: HTMLElement, error: unknown = "") {
    node.textContent = error instanceof Error ? error.message : String(error);
    node.hidden = !node.textContent;
  }

  function visibleEntries() {
    return [...entries.values()].filter(({ row }) => !row.closest("[hidden]"));
  }

  function reflectSelection() {
    for (const { key, row, button } of entries.values()) {
      const selected = selection.has(key);
      row.classList.toggle("library-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
  }

  function selectEntry(entry: SessionEntry, event: Pick<MouseEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">) {
    const toggle = event.altKey || event.ctrlKey || event.metaKey;
    const visible = visibleEntries();
    const start = visible.findIndex(({ key }) => key === anchor);
    if (!toggle) selection.clear();
    if (event.shiftKey && start !== -1) {
      const end = visible.indexOf(entry);
      const range = visible.slice(Math.min(start, end), Math.max(start, end) + 1);
      for (const { key } of range) selection.add(key);
    } else {
      if (toggle && selection.has(entry.key)) selection.delete(entry.key);
      else selection.add(entry.key);
      anchor = entry.key;
    }
    reflectSelection();
  }

  function markDrop(target: HTMLElement | null, position = "inside") {
    if (dropMarker && dropMarker !== target) delete dropMarker.dataset.dropPosition;
    dropMarker = target;
    if (target) target.dataset.dropPosition = position;
  }

  function clearDrag() {
    dragged = [];
    markDrop(null);
  }

  function canReorder(entry: SessionEntry) {
    return !search.value.trim() &&
      dragged.every((item) => item.parent === entry.parent && Boolean(item.path) === Boolean(entry.path)) &&
      !dragged.includes(entry);
  }

  function dropTarget(entry: SessionEntry, event: DragEvent): DropTarget | null {
    if (!dragged.length || dropInProgress || dragged.includes(entry)) return null;
    const bounds = entry.row.getBoundingClientRect();
    const offset = (event.clientY - bounds.top) / bounds.height;
    if (canReorder(entry) && (!entry.path || offset < 0.25 || offset > 0.75)) {
      return { nextTo: entry, after: offset >= 0.5 };
    }
    const parent = entry.path;
    return parent && dragged.every(({ path }) => !path || !withinFolder(parent, path)) ? { parent } : null;
  }

  function bindEntry(entry: SessionEntry, activate: () => void) {
    const { button, row, key } = entry;
    entries.set(key, entry);
    button.draggable = true;
    button.addEventListener("click", (event) => {
      if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
        selectEntry(entry, event);
      } else if (event.detail === 0 || (event.target as Element).closest(".folder-arrow")) {
        activate();
      } else {
        selectEntry(entry, event);
      }
    });
    button.addEventListener("dblclick", (event) => {
      if (!(event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
          && !(event.target as Element).closest(".folder-arrow")) activate();
    });
    button.addEventListener("keydown", (event) => {
      if (event.key === " ") {
        event.preventDefault();
        selectEntry(entry, event);
      }
    });
    button.addEventListener("dragstart", (event) => {
      if (!event.dataTransfer || dropInProgress) {
        event.preventDefault();
        return;
      }
      if (!selection.has(key)) {
        selection.clear();
        selection.add(key);
        anchor = key;
        reflectSelection();
      }
      dragged = visibleEntries().filter((item) => selection.has(item.key));
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("application/x-switchyard-session", "move");
      showError(moveError);
    });
    button.addEventListener("dragend", clearDrag);
    row.addEventListener("dragover", (event) => {
      event.stopPropagation();
      const target = dropTarget(entry, event);
      if (!target) {
        markDrop(null);
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      markDrop(row, "nextTo" in target ? target.after ? "after" : "before" : "inside");
    });
    row.addEventListener("dragleave", (event) => {
      if (dropMarker === row && !(event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) markDrop(null);
    });
    row.addEventListener("drop", (event) => {
      event.stopPropagation();
      const target = dropTarget(entry, event);
      if (!target) return;
      event.preventDefault();
      void applyDrop(target);
    });
  }

  function reorderDrop(items: SessionEntry[], { nextTo, after }: Extract<DropTarget, { nextTo: SessionEntry }>) {
    const siblings = [...entries.values()].filter((item) =>
      item.parent === nextTo.parent && Boolean(item.path) === Boolean(nextTo.path));
    const moved = new Set(items.map(({ key }) => key));
    const order = siblings.filter(({ key }) => !moved.has(key)).map(({ key }) => key);
    const index = order.indexOf(nextTo.key);
    order.splice(index + Number(after), 0, ...moved);
    const orderKey = `/${nextTo.parent}`;
    const siblingKeys = new Set(siblings.map(({ key }) => key));
    state.order[orderKey] = [...(state.order[orderKey] ?? []).filter((key) => !siblingKeys.has(key)), ...order];
  }

  async function moveDrop(items: SessionEntry[], parent: string) {
    const selectedFolders = items.flatMap(({ path }) => path ? [path] : []);
    const folders = selectedFolders.filter((path) => !selectedFolders.some((other) => other !== path && withinFolder(path, other)));
    const devices = items.filter(({ path, parent }) => !path && !folders.some((folder) => withinFolder(parent, folder)));
    const occupiedPaths = [...state.folders, ...actions.list().map(({ group }) => folderPath(group).join("/"))];
    const paths = new Set<string>();
    const relocations = folders.filter((path) => parentOf(path) !== parent).map((from) => {
      if (withinFolder(parent, from)) throw new Error("A folder cannot be moved into itself or its descendants.");
      const label = folderPath(from).at(-1);
      const to = parent ? `${parent}/${label}` : String(label);
      if (paths.has(to) || occupiedPaths.some((path) => withinFolder(path, to))) {
        throw new Error(`A folder already exists at “${to}”.`);
      }
      if ([...to].length > 60 || occupiedPaths.some((path) =>
        withinFolder(path, from) && [...(to + path.slice(from.length))].length > 60)) {
        throw new Error("This destination makes a folder path longer than 60 characters.");
      }
      paths.add(to);
      return { from, to };
    });
    const movedDevices = devices.filter((entry) => entry.parent !== parent);
    if (!relocations.length && !movedDevices.length) return;
    await actions.moveEntries(relocations.map(({ from }) => from), movedDevices.map(({ key }) => key.slice(7)), parent);
    for (const { from, to } of relocations) renameMetadata(from, to);
    for (const entry of movedDevices) {
      rememberFolder(entry.parent);
      const orderKey = `/${entry.parent}`;
      state.order[orderKey] = (state.order[orderKey] ?? []).filter((key) => key !== entry.key);
      const targetKey = `/${parent}`;
      state.order[targetKey] = [...(state.order[targetKey] ?? []).filter((key) => key !== entry.key), entry.key];
    }
    rememberFolder(parent);
    search.value = "";
    const parts = folderPath(parent);
    for (let end = 1; end <= parts.length; end++) collapsed.delete(parts.slice(0, end).join("/"));
    selection.clear();
    for (const { to } of relocations) selection.add(`folder:${to}`);
    for (const { key } of movedDevices) selection.add(key);
    anchor = [...selection][0] ?? null;
    if (cutPath && relocations.some(({ from }) => withinFolder(cutPath, from))) cutPath = "";
  }

  async function applyDrop(target: DropTarget) {
    const items = dragged;
    clearDrag();
    dropInProgress = true;
    showError(moveError);
    try {
      if ("nextTo" in target) reorderDrop(items, target);
      else await moveDrop(items, target.parent);
      persist();
      render();
    } catch (error) {
      showError(moveError, error);
    } finally {
      dropInProgress = false;
    }
  }

  for (const root of [toolbar, listing]) {
    root.addEventListener("dragover", (event) => {
      if (!dragged.length || dropInProgress) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      markDrop(root);
    });
    root.addEventListener("dragleave", (event) => {
      if (dropMarker === root && !(event.relatedTarget instanceof Node && root.contains(event.relatedTarget))) markDrop(null);
    });
    root.addEventListener("drop", (event) => {
      if (!dragged.length || dropInProgress) return;
      event.preventDefault();
      void applyDrop({ parent: "" });
    });
  }

  function render() {
    const root = tree(search.value);
    const searching = Boolean(search.value.trim());
    expandAll.disabled = collapseAll.disabled = searching;
    entries.clear();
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
        const button = row.querySelector<HTMLButtonElement>(".device-connect")!;
        bindEntry({ key: deviceIDs[index], parent: folder.path, row, button }, () => {
          try {
            actions.connect([profile]);
          } catch (error) {
            showError(moveError, error);
          }
        });
        bindContextMenu(row, button, (event, anchor) => {
          showEntryMenu(event, anchor, entries.get(deviceIDs[index])!, profile);
        });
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
        toggle.classList.toggle("folder-cut", child.path === cutPath);
        const arrow = document.createElement("span");
        arrow.className = "folder-arrow";
        arrow.innerHTML = icon("chevron");
        toggle.append(arrow, child.name);
        const content = document.createElement("div");
        content.className = "folder-content";
        content.hidden = !searching && collapsed.has(child.path);
        toggle.setAttribute("aria-expanded", String(!content.hidden));
        const toggleFolder = () => {
          content.hidden = !content.hidden;
          toggle.setAttribute("aria-expanded", String(!content.hidden));
          if (!searching) {
            if (content.hidden) collapsed.add(child.path);
            else collapsed.delete(child.path);
            persist();
          }
        };
        bindEntry({ key: folderIDs[index], parent: folder.path, path: child.path, row: header, button: toggle }, toggleFolder);
        const options = button("more", `Actions for ${child.path}`);
        options.setAttribute("aria-haspopup", "menu");
        const entry = entries.get(folderIDs[index])!;
        options.addEventListener("click", (event) => showEntryMenu(event, options, entry));
        bindContextMenu(header, toggle, (event, anchor) => showEntryMenu(event, anchor, entry));
        header.append(toggle);
        header.append(options);
        renderContents(child, content);
        section.append(header, content);
        container.append(section);
      }
    }

    renderContents(root, listing);
    reflectSelection();
  }

  function pasteAction(parent: string): ContextAction[] {
    if (!cutPath) return [];
    return [{
      label: "Paste folder",
      disabled: withinFolder(parent, cutPath) || parentOf(cutPath) === parent,
      run: () => {
        if (!findFolder(cutPath)) throw new Error("The cut folder no longer exists.");
        openForm(parent, cutPath, true);
      },
    }];
  }

  function showEntryMenu(event: MouseEvent | KeyboardEvent, trigger: HTMLElement, entry: SessionEntry, profile?: Profile) {
    if (!selection.has(entry.key)) {
      selection.clear();
      selection.add(entry.key);
      anchor = entry.key;
      reflectSelection();
    }
    const items = visibleEntries().filter(({ key }) => selection.has(key));
    const ids = new Set(items.filter(({ path }) => !path).map(({ key }) => key.slice(7)));
    const paths = items.flatMap(({ path }) => path ? [path] : []);
    const profiles = actions.list().filter(({ id, group }) =>
      ids.has(id) || paths.some((path) => withinFolder(folderPath(group).join("/"), path)));
    const single = items.length === 1;
    const selectedFolders = outermostFolders(paths);
    const deleteFoldersLabel = selectedFolders.length > 1
      ? `Delete ${selectedFolders.length} folders…`
      : "Delete folder…";
    const groups: ContextAction[][] = [
      [
        { label: profiles.length > 1 ? `Connect ${profiles.length} sessions` : "Connect", disabled: !profiles.length, run: () => actions.connect(profiles) },
        { label: "Open SFTP", disabled: !profiles.length, run: () => actions.connect(profiles, "sftp") },
      ],
      [
        { label: profiles.length > 1 ? `Edit ${profiles.length} sessions` : "Edit session", disabled: !profiles.length, run: () => actions.editProfiles(profiles) },
        { label: "Move selection…", run: () => openForm(entry.parent, "", true, items) },
        { label: "Export selected sessions…", disabled: !profiles.length, run: () => actions.exportProfiles(profiles) },
      ],
    ];
    if (entry.path && single) {
      const path = entry.path;
      groups.push([
        { label: "New session here", run: () => actions.addDevice(path) },
        { label: "New subfolder", run: () => openForm(path) },
        { label: "Rename folder…", run: () => openForm(parentOf(path), path) },
        { label: "Cut folder", run: () => {
          cutPath = path;
          render();
          entries.get(entry.key)?.button.focus();
        } },
        ...pasteAction(path),
        { label: collapsed.has(path) ? "Expand folder" : "Collapse folder", disabled: Boolean(search.value.trim()), run: () => toggleFolderEntry(path) },
        { label: deleteFoldersLabel, run: () => confirmFolderDeletion(selectedFolders) },
      ]);
    } else if (selectedFolders.length) {
      groups.push([
        { label: deleteFoldersLabel, run: () => confirmFolderDeletion(selectedFolders) },
      ]);
    }
    if (profile && single) groups.push([{ label: "Remove saved session…", run: () => actions.removeProfile(profile) }]);
    if (single) {
      const siblings = [...entries.values()].filter((item) =>
        item.parent === entry.parent && Boolean(item.path) === Boolean(entry.path));
      const position = siblings.indexOf(entry);
      groups.push([
        { label: "Move up", disabled: position <= 0, run: () => moveEntry(entry, -1) },
        { label: "Move down", disabled: position === -1 || position >= siblings.length - 1, run: () => moveEntry(entry, 1) },
      ]);
    }
    openContextMenu(event, trigger, single ? entry.path ?? profile?.name ?? "Saved session" : `${items.length} selected`,
      groups, (error) => showError(moveError, error));
  }

  function openForm(parent: string, current = "", moveFolder = false, selectionToMove: SessionEntry[] = []) {
    parentPath = parent;
    renamePath = current;
    moving = moveFolder;
    movingSelection = selectionToMove;
    name.value = folderPath(current).at(-1) ?? "";
    name.required = !moving;
    get("device-folder-name-field").hidden = moving;
    get("device-folder-parent-field").hidden = !moving;
    get("device-folder-title").textContent = movingSelection.length ? "Move selection" : moving ? `Move ${current}` : current ? "Rename folder" : "New folder";
    save.textContent = movingSelection.length ? "Move" : moving ? "Move folder" : "Save folder";
    if (moving) {
      destination.replaceChildren(new Option("Session Manager (top level)", ""));
      function addDestinations(folder: DeviceFolder) {
        for (const child of folder.folders.values()) {
          if ((current && withinFolder(child.path, current)) || movingSelection.some(({ path }) => path && withinFolder(child.path, path))) continue;
          destination.add(new Option(child.path, child.path));
          addDestinations(child);
        }
      }
      addDestinations(tree(""));
      destination.value = parent;
    }
    showError(formError);
    formDialog.showModal();
    if (moving) destination.focus();
    else name.select();
  }

  function renameMetadata(from: string, to: string) {
    const remap = (path: string) => withinFolder(path, from) ? to + path.slice(from.length) : path;
    state.folders = state.folders.map(remap);
    rememberFolder(parentOf(from));
    rememberFolder(to);
    for (const key of [...selection]) {
      if (!key.startsWith("folder:") || !withinFolder(key.slice(7), from)) continue;
      selection.delete(key);
      selection.add(`folder:${remap(key.slice(7))}`);
    }
    if (anchor?.startsWith("folder:")) anchor = `folder:${remap(anchor.slice(7))}`;
    const paths = [...collapsed].map(remap);
    collapsed.clear();
    for (const path of paths) collapsed.add(path);
    state.order = Object.fromEntries(Object.entries(state.order).map(([key, entries]) => [
      `/${remap(key.slice(1))}`,
      entries.map((entry) => entry.startsWith("folder:") ? `folder:${remap(entry.slice(7))}` : entry),
    ]));
    const fromParent = `/${parentOf(from)}`;
    const toParent = `/${parentOf(to)}`;
    if (fromParent !== toParent) {
      const key = `folder:${to}`;
      state.order[fromParent] = (state.order[fromParent] ?? []).filter((entry) => entry !== key);
      state.order[toParent] = [...(state.order[toParent] ?? []).filter((entry) => entry !== key), key];
    }
  }

  function rootMenu(event: MouseEvent | KeyboardEvent, trigger: HTMLElement) {
    if ((event.target as HTMLElement).closest(".device, .device-folder-header")) return;
    openContextMenu(event, trigger, "Session Manager", [
      [
        { label: "New session", run: () => actions.addDevice("") },
        { label: "New folder", run: () => openForm("") },
        ...pasteAction(""),
      ],
      [{ label: "Refresh library", run: actions.refresh }],
    ], (error) => showError(moveError, error));
  }

  const heading = toolbar.querySelector("h2")!;
  heading.tabIndex = 0;
  bindContextMenu(listing, heading, rootMenu);
  bindContextMenu(toolbar, heading, rootMenu);

  search.addEventListener("input", () => {
    selection.clear();
    anchor = null;
    render();
  });
  listing.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    selection.clear();
    anchor = null;
    reflectSelection();
  });
  refresh.addEventListener("click", async () => {
    refresh.disabled = true;
    try {
      await actions.refresh();
    } finally {
      refresh.disabled = false;
    }
  });
  expandAll.addEventListener("click", () => setAllFolders(true));
  collapseAll.addEventListener("click", () => setAllFolders(false));
  get("add-device-folder").addEventListener("click", () => openForm(""));
  function confirmFolderDeletion(paths: string[]) {
    const targets = outermostFolders(paths)
      .map((path) => ({ path, folder: findFolder(path) }))
      .filter((target): target is { path: string; folder: DeviceFolder } =>
        Boolean(target.path) && Boolean(target.folder));
    if (!targets.length) return;
    const folders = targets.map(({ path }) => path);
    const ids = [...new Set(targets.flatMap(({ folder }) => devicesIn(folder).map(({ id }) => id)))];
    deletion = { folders, ids };
    const count = ids.length;
    const devices = count === 1 ? "1 saved device" : `${count} saved devices`;
    get("delete-folder-description").textContent = folders.length === 1
      ? `Delete “${folders[0]}”, including any subfolders${count ? ` and its ${devices}` : ""}?`
      : `Delete ${folders.length} folders, including any subfolders${count ? ` and their ${devices}` : ""}?`;
    get("delete-folder-title").textContent = folders.length === 1 ? "Delete folder" : `Delete ${folders.length} folders`;
    confirmDelete.textContent = folders.length === 1 ? "Delete folder" : `Delete ${folders.length} folders`;
    showError(deleteError);
    deleteDialog.showModal();
  }
  deleteDialog.addEventListener("cancel", (event) => {
    if (confirmDelete.disabled) event.preventDefault();
  });
  get("cancel-delete-folder").addEventListener("click", () => {
    if (!confirmDelete.disabled) deleteDialog.close();
  });
  confirmDelete.addEventListener("click", async () => {
    if (!deletion || confirmDelete.disabled) return;
    const { folders, ids } = deletion;
    confirmDelete.disabled = true;
    showError(deleteError);
    try {
      await actions.deleteFolders(folders, ids);
      const kept = (entry: string) => !folders.some((folder) => withinFolder(entry, folder));
      state.folders = state.folders.filter(kept);
      for (const key of selection) {
        const removedFolder = key.startsWith("folder:") && !kept(key.slice(7));
        const removedDevice = key.startsWith("device:") && ids.includes(key.slice(7));
        if (removedFolder || removedDevice) selection.delete(key);
      }
      if (anchor && !selection.has(anchor)) anchor = null;
      for (const folder of folders) rememberFolder(parentOf(folder));
      for (const entry of collapsed) if (!kept(entry)) collapsed.delete(entry);
      for (const [key, entries] of Object.entries(state.order)) {
        if (!kept(key.slice(1))) delete state.order[key];
        else state.order[key] = entries.filter((entry) => !entry.startsWith("folder:") || kept(entry.slice(7)));
      }
      if (cutPath && !kept(cutPath)) cutPath = "";
      persist();
      deleteDialog.close();
      render();
      search.focus();
    } catch (error) {
      showError(deleteError, error);
    } finally {
      confirmDelete.disabled = false;
    }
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
    const parent = moving ? destination.value : parentPath;
    if (movingSelection.length) {
      save.disabled = true;
      showError(formError);
      try {
        await moveDrop(movingSelection, parent);
        persist();
        formDialog.close();
        render();
        search.focus();
      } catch (error) {
        showError(formError, error);
      } finally {
        save.disabled = false;
      }
      return;
    }
    const label = name.value.trim();
    const path = parent ? `${parent}/${label}` : label;
    if (!label || /[/\p{Cc}]/u.test(label) || [...path].length > 60) {
      showError(formError, "Enter a name without slashes or control characters. The full path can be up to 60 characters.");
      return;
    }
    if (path === renamePath) {
      formDialog.close();
      return;
    }
    if (renamePath && withinFolder(parent, renamePath)) {
      showError(formError, "Choose a destination outside this folder.");
      return;
    }
    if (findFolder(path)) {
      showError(formError, "A folder already exists at that path.");
      return;
    }
    if (renamePath && [...state.folders, ...actions.list().map(({ group }) => folderPath(group).join("/"))]
      .some((entry) => withinFolder(entry, renamePath) && [...(path + entry.slice(renamePath.length))].length > 60)) {
      showError(formError, "This destination makes a subfolder path longer than 60 characters.");
      return;
    }
    save.disabled = true;
    showError(formError);
    try {
      if (renamePath) {
        await actions.renameFolder(renamePath, path);
        renameMetadata(renamePath, path);
        if (cutPath && withinFolder(cutPath, renamePath)) cutPath = "";
      } else {
        rememberFolder(path);
      }
      for (const part of folderPath(parent).map((_, index, parts) => parts.slice(0, index + 1).join("/"))) {
        collapsed.delete(part);
      }
      persist();
      search.value = "";
      formDialog.close();
      render();
      search.focus();
    } catch (error) {
      showError(formError, error);
    } finally {
      save.disabled = false;
    }
  });

  return { render, tree };
}
