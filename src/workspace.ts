import type { Endpoint, ProfileFields, SerialOptions, SessionKind, SshOptions } from "./desktop";

export type Layout = "tabs" | "columns" | "rows";
export type Theme = "dark" | "light" | "solarized" | "system";

export interface TerminalSettings {
  theme: Theme;
  fontSize: number;
  scrollback: number;
  reopenDevices?: boolean;
}

export interface SessionDescriptor {
  name: string;
  endpoint: Endpoint | null;
  kind: SessionKind;
  serial?: SerialOptions | null;
}

export interface Snapshot {
  name: string;
  layout: Layout;
  sessions: SessionDescriptor[];
}

export const keys = {
  settings: "switchyard-terminal-v1",
  snapshots: "switchyard-snapshots-v1",
  notes: "switchyard-notes-v1",
  reopen: "switchyard-reopen-devices-v1",
};

export function readStored<T>(key: string, initial: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as T ?? initial;
  } catch {
    return initial;
  }
}

function parseDelimited(text: string, delimiter: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        field += char;
      }
    } else if (char === delimiter || char === "\n" || char === "\r") {
      record.push(field);
      field = "";
      closedQuote = false;
      if (char !== delimiter) {
        if (record.some(Boolean)) records.push(record);
        record = [];
        if (char === "\r" && text[index + 1] === "\n") index += 1;
      }
    } else if (char === '"' && !field && !closedQuote) {
      quoted = true;
    } else if (closedQuote || char === '"') {
      throw new Error("A delimited field contains unexpected quotes.");
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error("A delimited field is missing its closing quote.");
  record.push(field);
  if (record.some(Boolean)) records.push(record);
  return records;
}

function profilePort(value: unknown) {
  if (value === "" || value == null) return null;
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > 65535) {
    throw new Error("SSH ports must be whole numbers between 1 and 65535.");
  }
  return number;
}

function readBackupDevice(entry: unknown): ProfileFields {
  if (typeof entry !== "object" || entry === null || !("host" in entry)
    || typeof entry.host !== "string" || !entry.host.trim()) {
    throw new Error("Each device needs a host.");
  }
  const fields = entry as Record<string, unknown>;
  for (const key of ["name", "username", "group"]) {
    if (fields[key] != null && typeof fields[key] !== "string") throw new Error(`Invalid device ${key}.`);
  }
  const host = entry.host.trim();
  const device = { host, name: String(fields.name ?? "").trim() || host, group: String(fields.group ?? "").trim(),
    username: String(fields.username ?? "").trim(), port: profilePort(fields.port) };
  if (fields.options == null) return device;
  if (typeof fields.options !== "object" || Array.isArray(fields.options)) throw new Error("Invalid SSH options.");
  const options = fields.options as Partial<SshOptions>;
  return { ...device, options: {
    identityFile: options.identityFile ?? "", certificateFile: options.certificateFile ?? "",
    jumpHost: options.jumpHost ?? "", keepAlive: options.keepAlive ?? null, socksPort: options.socksPort ?? null,
    compression: options.compression ?? false, forwardAgent: options.forwardAgent ?? false, forwardX11: options.forwardX11 ?? false,
    tcpForward: options.tcpForward ?? null,
  } };
}

export function parseDevices(text: string, filename: string): ProfileFields[] {
  const content = text.replace(/^\uFEFF/, "");
  if (filename.toLowerCase().endsWith(".json")) {
    const backup: unknown = JSON.parse(content);
    if (typeof backup !== "object" || backup === null || !("devices" in backup)
      || !Array.isArray(backup.devices) || !("version" in backup) || backup.version !== 1) {
      throw new Error("Choose a Switchyard device backup with version 1.");
    }
    return backup.devices.map(readBackupDevice);
  }
  const [header, ...rows] = parseDelimited(content, filename.toLowerCase().endsWith(".tsv") ? "\t" : ",");
  const columns = header?.map((cell) => cell.trim().toLowerCase()) ?? [];
  if (!columns.includes("host")) throw new Error("The first row must contain a host column.");
  const lookup = (column: string) => columns.indexOf(column);
  return rows.map((row, index) => {
    if (row.length !== columns.length) throw new Error(`Device row ${index + 2} has the wrong number of columns.`);
    const get = (column: string) => row[lookup(column)]?.trim() ?? "";
    return readBackupDevice({ host: get("host"), name: get("name"), username: get("username"), group: get("group"), port: get("port") });
  });
}
