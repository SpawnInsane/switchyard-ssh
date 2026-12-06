import { Channel, invoke, isTauri } from "@tauri-apps/api/core";

export interface Endpoint {
  host: string;
  username: string;
  port: number | null;
}

export interface ProfileFields extends Endpoint {
  name: string;
  group: string;
}

export interface Profile extends ProfileFields {
  id: string;
}

export type SessionEvent = { type: "output"; data: string } | { type: "exit"; status: string };

interface TerminalSize {
  cols: number;
  rows: number;
}

const previewKey = "switchyard-browser-preview-profiles";

export async function listProfiles(): Promise<Profile[]> {
  if (isTauri()) return invoke("list_profiles");
  return JSON.parse(localStorage.getItem(previewKey) ?? "[]") as Profile[];
}

export async function saveProfile(id: string | null, fields: ProfileFields): Promise<Profile[]> {
  if (isTauri()) return invoke("save_profile", { id, fields });
  const profiles = await listProfiles();
  const device = { ...fields, id: id ?? crypto.randomUUID() };
  const next = id ? profiles.map((profile) => profile.id === id ? device : profile) : [...profiles, device];
  localStorage.setItem(previewKey, JSON.stringify(next));
  return next;
}

export async function deleteProfile(id: string): Promise<Profile[]> {
  if (isTauri()) return invoke("delete_profile", { id });
  const next = (await listProfiles()).filter((profile) => profile.id !== id);
  localStorage.setItem(previewKey, JSON.stringify(next));
  return next;
}

export async function startSession(
  endpoint: Endpoint,
  size: TerminalSize,
  onEvent: (event: SessionEvent) => void,
): Promise<string> {
  if (!isTauri()) throw new Error("Open the desktop app to start an SSH session.");
  const output = new Channel<SessionEvent>(onEvent);
  return invoke("start_session", { endpoint, ...size, output });
}

export function writeSession(id: string, bytes: Uint8Array): Promise<void> {
  return invoke("write_session", { id, bytes: Array.from(bytes) });
}

export function resizeSession(id: string, size: TerminalSize): Promise<void> {
  return invoke("resize_session", { id, ...size });
}

export function closeSession(id: string): Promise<void> {
  return invoke("close_session", { id });
}
