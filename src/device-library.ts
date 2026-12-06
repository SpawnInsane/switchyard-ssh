import { updateProfiles } from "./desktop";
import type { Profile, ProfileEdit } from "./desktop";

export interface DeviceFolder {
  path: string;
  name: string;
  devices: Profile[];
  folders: Map<string, DeviceFolder>;
}

export function folderPath(group: string): string[] {
  return group.split("/").map((part) => part.trim()).filter(Boolean);
}

export function matchesDevice(profile: Profile, query: string) {
  return [profile.name, profile.group, profile.host, profile.username,
    folderPath(profile.group).join("/")].some((part) => part.toLocaleLowerCase().includes(query));
}

export function deviceFolders(profiles: Profile[]): DeviceFolder {
  const root: DeviceFolder = { path: "", name: "", devices: [], folders: new Map() };
  for (const profile of [...profiles].sort((a, b) => a.name.localeCompare(b.name))) {
    let folder = root;
    for (const part of folderPath(profile.group)) {
      let child = folder.folders.get(part);
      if (!child) {
        const path = folder.path ? `${folder.path}/${part}` : part;
        child = { path, name: part, devices: [], folders: new Map() };
        folder.folders.set(part, child);
      }
      folder = child;
    }
    folder.devices.push(profile);
  }
  return root;
}

interface DeviceManagerActions {
  list(): Profile[];
  set(profiles: Profile[]): void;
  connect(profiles: Profile[]): void;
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
  const editGroup = get<HTMLInputElement>("bulk-edit-group");
  const editUsername = get<HTMLInputElement>("bulk-edit-username");
  const group = form.elements.namedItem("group") as HTMLInputElement;
  const username = form.elements.namedItem("username") as HTMLInputElement;
  const portMode = form.elements.namedItem("portMode") as HTMLSelectElement;
  const port = form.elements.namedItem("port") as HTMLInputElement;

  const visible = () => actions.list().filter((profile) => matchesDevice(profile, filter.value.trim().toLocaleLowerCase()))
    .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  const selection = () => actions.list().filter(({ id }) => selected.has(id));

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
    const size = selected.size;
    get("selected-device-count").textContent = `${size} selected`;
    edit.disabled = open.disabled = size === 0;
  }

  function render() {
    listing.replaceChildren();
    const devices = visible();
    if (!devices.length) listing.textContent = "No matching devices.";
    for (const device of devices) {
      const row = document.createElement("label");
      row.className = "managed-device";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = selected.has(device.id);
      const label = document.createElement("span");
      const name = document.createElement("strong");
      name.textContent = device.name;
      const extra = document.createElement("small");
      extra.textContent = [folderPath(device.group).join(" / "), device.host].filter(Boolean).join(" · ");
      label.append(name, extra);
      row.append(check, label);
      listing.append(row);
      check.addEventListener("change", () => {
        if (check.checked) selected.add(device.id);
        else selected.delete(device.id);
        reflectSelection();
      });
    }
    reflectSelection();
  }

  function reflectEdits() {
    group.disabled = !editGroup.checked;
    username.disabled = !editUsername.checked;
    port.disabled = portMode.value !== "explicit";
    port.required = !port.disabled;
    get("bulk-port-label").hidden = port.disabled;
    apply.disabled = !(editGroup.checked || editUsername.checked || portMode.value);
  }

  get("manage-devices").addEventListener("click", () => {
    selected.clear();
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
  edit.addEventListener("click", () => {
    form.reset();
    setError(bulkError);
    get("bulk-device-count").textContent = `Apply these changes to ${selected.size} selected ${selected.size === 1 ? "device" : "devices"}.`;
    reflectEdits();
    bulk.showModal();
    editGroup.focus();
  });
  open.addEventListener("click", () => {
    try {
      actions.connect(selection());
      dialog.close();
    } catch (error) {
      setError(manageError, error);
    }
  });

  for (const control of [editGroup, editUsername, portMode]) {
    control.addEventListener("change", reflectEdits);
  }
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
    if (editGroup.checked) changes.group = group.value;
    if (editUsername.checked) changes.username = username.value;
    if (portMode.value === "default") changes.port = { mode: "default" };
    if (portMode.value === "explicit") changes.port = { mode: "explicit", value: port.valueAsNumber };

    saving = true;
    apply.disabled = true;
    form.inert = true;
    setError(bulkError);
    try {
      actions.set(await updateProfiles([...selected], changes));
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
}
