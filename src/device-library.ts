import { updateProfiles } from "./desktop";
import type { Profile, ProfileEdit } from "./desktop";

export interface DeviceFolder {
  path: string;
  name: string;
  devices: Profile[];
  folders: Map<string, DeviceFolder>;
}

export interface DeviceLibraryState {
  folders: string[];
  collapsed: string[];
  order: Record<string, string[]>;
}

const natural = new Intl.Collator(undefined, { numeric: true });

export function folderPath(group: string): string[] {
  return group.split("/").map((part) => part.trim()).filter(Boolean);
}

export function withinFolder(path: string, folder: string) {
  return !folder || path === folder || path.startsWith(`${folder}/`);
}

export function deviceFolders(profiles: Profile[], folders: string[] = [], query = ""): DeviceFolder {
  const root: DeviceFolder = { path: "", name: "", devices: [], folders: new Map() };
  const needle = query.trim().toLocaleLowerCase();
  const folderSearch = needle.endsWith("/");
  const folderNeedle = folderPath(needle.slice(0, -1)).join("/");

  function ensureFolder(group: string) {
    let folder = root;
    for (const part of folderPath(group)) {
      let child = folder.folders.get(part);
      if (!child) {
        const path = folder.path ? `${folder.path}/${part}` : part;
        child = { path, name: part, devices: [], folders: new Map() };
        folder.folders.set(part, child);
      }
      folder = child;
    }
    return folder;
  }

  function matchesFolder(group: string) {
    const path = folderPath(group.toLocaleLowerCase()).join("/");
    return path !== "" && path.includes(folderNeedle);
  }

  for (const path of folders) {
    if (!needle || (folderSearch && matchesFolder(path))) ensureFolder(path);
  }
  for (const profile of profiles) {
    const matches = folderSearch
      ? matchesFolder(profile.group)
      : [profile.name, profile.host, profile.username, profile.description ?? "", profile.group, folderPath(profile.group).join("/")]
        .some((part) => part.toLocaleLowerCase().includes(needle));
    if (matches) ensureFolder(profile.group).devices.push(profile);
  }
  return root;
}

export function orderedEntries<T extends { name: string }>(
  entries: Iterable<T>,
  id: (entry: T) => string,
  state: DeviceLibraryState,
  parent: string,
): T[] {
  const positions = new Map((state.order[parent] ?? []).map((key, index) => [key, index]));
  const position = (entry: T) => positions.get(id(entry)) ?? Number.MAX_SAFE_INTEGER;
  return [...entries].sort((a, b) => position(a) - position(b) || natural.compare(a.name, b.name));
}

export function devicesIn(folder: DeviceFolder): Profile[] {
  return folder.devices.concat(...[...folder.folders.values()].map(devicesIn));
}

/** Every folder path in the tree, parents before their children. */
export function folderPaths(root: DeviceFolder): string[] {
  const paths: string[] = [];
  const walk = (folder: DeviceFolder) => {
    for (const child of folder.folders.values()) {
      paths.push(child.path);
      walk(child);
    }
  };
  walk(root);
  return paths;
}

/** The given paths with any path nested inside another one removed. */
export function outermostFolders(paths: Iterable<string>): string[] {
  const all = [...new Set(paths)].filter(Boolean);
  return all.filter((path) => !all.some((other) => other !== path && withinFolder(path, other)));
}

interface DeviceManagerActions {
  tree(query: string): DeviceFolder;
  set(profiles: Profile[]): void;
  connect(profiles: Profile[]): void;
  exportDevices(profiles: Profile[], redact: boolean): Promise<boolean>;
}

export function bindDeviceManager(actions: DeviceManagerActions) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const dialog = get<HTMLDialogElement>("device-manager");
  const bulk = get<HTMLDialogElement>("bulk-devices");
  const form = get<HTMLFormElement>("bulk-device-form");
  const filter = get<HTMLInputElement>("manage-device-filter");
  const selectShown = get<HTMLInputElement>("select-visible-devices");
  const listing = get("managed-devices");
  const selected = new Set<string>();
  const manageError = get("device-manager-error");
  const bulkError = get("bulk-device-error");
  const edit = get<HTMLButtonElement>("edit-selected-devices");
  const open = get<HTMLButtonElement>("open-selected-devices");
  const apply = get<HTMLButtonElement>("apply-bulk-devices");
  const exportButton = get<HTMLButtonElement>("export-selected-devices");
  const redact = get<HTMLInputElement>("redact-selected-devices");
  let exporting = false;
  let editIds: string[] = [];
  const editDescription = get<HTMLInputElement>("bulk-edit-description");
  const description = form.elements.namedItem("description") as HTMLInputElement;
  const editGroup = get<HTMLInputElement>("bulk-edit-group");
  const editUsername = get<HTMLInputElement>("bulk-edit-username");
  const group = form.elements.namedItem("group") as HTMLInputElement;
  const username = form.elements.namedItem("username") as HTMLInputElement;
  const portMode = form.elements.namedItem("portMode") as HTMLSelectElement;
  const port = form.elements.namedItem("port") as HTMLInputElement;

  const visible = () => devicesIn(actions.tree(filter.value));
  const selection = () => devicesIn(actions.tree("")).filter(({ id }) => selected.has(id));

  function setError(element: HTMLElement, error: unknown = "") {
    element.textContent = error instanceof Error ? error.message : String(error);
    element.hidden = !element.textContent;
  }

  function reflectSelection() {
    const shown = visible();
    const checked = shown.filter(({ id }) => selected.has(id)).length;
    selectShown.disabled = !shown.length;
    selectShown.checked = shown.length > 0 && shown.length === checked;
    selectShown.indeterminate = checked > 0 && shown.length !== checked;
    const size = selection().length;
    get("selected-device-count").textContent = `${size} selected`;
    edit.disabled = open.disabled = size === 0;
    exportButton.disabled = exporting || size === 0;
  }

  function render() {
    listing.replaceChildren();
    const tree = actions.tree(filter.value);
    const devices = devicesIn(tree);
    if (!devices.length) listing.textContent = "No matching devices.";
    const checks = new Map<string, HTMLInputElement>();
    const groups: Array<{ check: HTMLInputElement; devices: Profile[] }> = [];
    function reflectFolders() {
      for (const { check, devices } of groups) {
        const count = devices.filter(({ id }) => selected.has(id)).length;
        check.checked = count === devices.length;
        check.indeterminate = count > 0 && count < devices.length;
      }
      reflectSelection();
    }

    function renderDevice(device: Profile, container: HTMLElement) {
      const row = document.createElement("label");
      row.className = "managed-device";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = selected.has(device.id);
      checks.set(device.id, check);
      const label = document.createElement("span");
      const name = document.createElement("strong");
      name.textContent = device.name;
      const extra = document.createElement("small");
      extra.textContent = [device.host, device.description].filter(Boolean).join(" · ");
      label.append(name, extra);
      row.append(check, label);
      container.append(row);
      check.addEventListener("change", () => {
        if (check.checked) selected.add(device.id);
        else selected.delete(device.id);
        reflectFolders();
      });
    }

    function renderFolder(folder: DeviceFolder, container: HTMLElement) {
      for (const device of folder.devices) renderDevice(device, container);
      for (const child of folder.folders.values()) {
        const descendants = devicesIn(child);
        if (!descendants.length) continue;
        const branch = document.createElement("div");
        branch.className = "managed-device-branch";
        const label = document.createElement("label");
        label.className = "managed-device managed-device-folder";
        const check = document.createElement("input");
        check.type = "checkbox";
        check.setAttribute("aria-label", `Select visible devices in ${child.path}`);
        label.append(check, child.name);
        branch.append(label);
        container.append(branch);
        groups.push({ check, devices: descendants });
        check.addEventListener("change", () => {
          for (const { id } of descendants) {
            if (check.checked) selected.add(id);
            else selected.delete(id);
            const deviceCheck = checks.get(id);
            if (deviceCheck) deviceCheck.checked = check.checked;
          }
          reflectFolders();
        });
        renderFolder(child, branch);
      }
    }

    renderFolder(tree, listing);
    reflectFolders();
  }

  function reflectEdits() {
    description.disabled = !editDescription.checked;
    group.disabled = !editGroup.checked;
    username.disabled = !editUsername.checked;
    port.disabled = portMode.value !== "explicit";
    port.required = !port.disabled;
    get("bulk-port-label").hidden = port.disabled;
    apply.disabled = !(editDescription.checked || editGroup.checked || editUsername.checked || portMode.value);
  }

  get("manage-devices").addEventListener("click", () => {
    selected.clear();
    redact.checked = true;
    filter.value = "";
    setError(manageError);
    render();
    dialog.showModal();
    filter.focus();
  });
  filter.addEventListener("input", render);
  selectShown.addEventListener("change", () => {
    for (const { id } of visible()) {
      if (selectShown.checked) selected.add(id);
      else selected.delete(id);
    }
    render();
  });
  function editProfiles(profiles: Profile[]) {
    if (bulk.open || !profiles.length) return;
    editIds = profiles.map(({ id }) => id);
    form.reset();
    setError(bulkError);
    const count = editIds.length;
    get("bulk-device-count").textContent = `Apply these changes to ${count} selected ${count === 1 ? "device" : "devices"}.`;
    reflectEdits();
    bulk.showModal();
    editGroup.focus();
  }
  edit.addEventListener("click", () => editProfiles(selection()));
  open.addEventListener("click", () => {
    try {
      actions.connect(selection());
      dialog.close();
    } catch (error) {
      setError(manageError, error);
    }
  });

  for (const control of [editDescription, editGroup, editUsername, portMode]) {
    control.addEventListener("change", reflectEdits);
  }
  exportButton.addEventListener("click", async () => {
    if (exporting) return;
    const targets = selection();
    if (!targets.length) return;
    exporting = true;
    reflectSelection();
    setError(manageError);
    try {
      if (await actions.exportDevices(targets, redact.checked)) dialog.close();
    } catch (error) {
      setError(manageError, error);
    } finally {
      exporting = false;
      reflectSelection();
    }
  });
  let saving = false;
  get("cancel-bulk-devices").addEventListener("click", () => {
    if (!saving) bulk.close();
  });
  bulk.addEventListener("cancel", (event) => {
    if (saving) event.preventDefault();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || apply.disabled) return;
    const changes: ProfileEdit = {};
    if (editDescription.checked) changes.description = description.value;
    if (editGroup.checked) changes.group = group.value;
    if (editUsername.checked) changes.username = username.value;
    if (portMode.value === "default") changes.port = { mode: "default" };
    if (portMode.value === "explicit") changes.port = { mode: "explicit", value: port.valueAsNumber };

    saving = true;
    apply.disabled = true;
    form.inert = true;
    setError(bulkError);
    try {
      actions.set(await updateProfiles(editIds, changes));
      render();
      bulk.close();
    } catch (error) {
      setError(bulkError, error);
    } finally {
      saving = false;
      form.inert = false;
      reflectEdits();
    }
  });
  return { editProfiles };
}
