import type { DeviceTerminalPreferences, Endpoint, Profile, ProfileFields, SerialOptions, SessionKind, SshOptions, TerminalTheme } from "./desktop";
import { parseSettingsExport } from "./settings-export";
import type { DeviceImport } from "./settings-export";

export type Layout = "tabs" | "columns" | "rows";
export type Theme = TerminalTheme;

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
  useVault?: boolean;
}

export interface Snapshot {
  name: string;
  layout: Layout;
  sessions: SessionDescriptor[];
  startup?: boolean;
}

export const keys = {
  settings: "switchyard-terminal-v1",
  snapshots: "switchyard-snapshots-v1",
  notes: "switchyard-notes-v1",
  reopen: "switchyard-reopen-devices-v1",
  defaults: "switchyard-connection-defaults-v1",
  deviceLibrary: "switchyard-device-library-v1",
  sidebar: "switchyard-sidebar-v1",
  keywords: "switchyard-keywords-v1",
  updates: "switchyard-updates-v1",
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

export function readTerminalPreferences(value: unknown): DeviceTerminalPreferences {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid terminal preferences.");
  const data = value as Record<string, unknown>;
  const choice = <T extends string>(label: string, input: unknown, choices: readonly T[]): T | null => {
    if (input == null || input === "") return null;
    const found = choices.find((entry) => entry === input);
    if (!found) throw new Error(`Invalid terminal ${label}.`);
    return found;
  };
  const integer = (label: string, input: unknown, min: number, max: number) => {
    if (input == null || input === "") return null;
    const number = typeof input === "string" && /^\d+$/.test(input) ? Number(input) : input;
    if (typeof number !== "number" || !Number.isInteger(number) || number < min || number > max) {
      throw new Error(`Terminal ${label} must be a whole number between ${min} and ${max}.`);
    }
    return number;
  };
  return {
    theme: choice("theme", data.theme, ["dark", "light", "solarized", "system"] as const),
    fontSize: integer("font size", data.fontSize, 10, 32),
    scrollback: integer("scrollback", data.scrollback, 100, 128000),
    columns: integer("columns", data.columns, 2, 1000),
    rows: integer("rows", data.rows, 1, 500),
    cursor: choice("cursor", data.cursor, ["bar", "block", "underline"] as const),
    term: choice("type", data.term, ["xterm-256color", "xterm", "vt100", "vt102", "vt220", "vt320", "ansi", "scoansi", "linux", "dumb"] as const),
  };
}

const protocolIds = ["ssh", "sftp", "telnet", "raw"] as const;

function readProtocol(value: unknown): ProfileFields["protocol"] {
  if (value == null || value === "") return "ssh";
  const found = protocolIds.find((id) => id === value);
  if (!found) throw new Error("Choose a protocol of SSH, SFTP, Telnet, or Raw TCP.");
  return found;
}

function readLogon(value: unknown): NonNullable<ProfileFields["logon"]> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid logon actions.");
  }
  const data = value as Record<string, unknown>;
  if (data.initialCommand != null && typeof data.initialCommand !== "string") {
    throw new Error("Invalid logon command.");
  }
  if (data.expectSend != null && !Array.isArray(data.expectSend)) {
    throw new Error("Invalid logon steps.");
  }
  const steps = (data.expectSend ?? []) as unknown[];
  if (steps.length > 32) throw new Error("Use at most 32 logon steps.");
  return {
    initialCommand: String(data.initialCommand ?? ""),
    sendInitialCarriageReturn: data.sendInitialCarriageReturn === true,
    expectSend: steps.map((step) => {
      if (typeof step !== "object" || step === null) throw new Error("Invalid logon step.");
      const entry = step as Record<string, unknown>;
      if (typeof entry.expect !== "string" || typeof entry.send !== "string") {
        throw new Error("Invalid logon step.");
      }
      return {
        expect: entry.expect,
        send: entry.send,
        timeoutMs: typeof entry.timeoutMs === "number" ? entry.timeoutMs : null,
      };
    }),
  };
}

function readLogging(value: unknown): NonNullable<ProfileFields["logging"]> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid logging settings.");
  }
  const data = value as Record<string, unknown>;
  const mode = data.mode === "screen" ? "screen" : "raw";
  return {
    mode,
    filename: typeof data.filename === "string" ? data.filename.slice(0, 120) : "",
    startOnConnect: data.startOnConnect === true,
    timestamp: data.timestamp === true,
    midnightRollover: data.midnightRollover === true,
    uniqueName: data.uniqueName !== false,
    append: data.append === true,
  };
}

function readBackupDevice(entry: unknown): ProfileFields {
  if (typeof entry !== "object" || entry === null || !("host" in entry)
    || typeof entry.host !== "string" || !entry.host.trim()) {
    throw new Error("Each device needs a host.");
  }
  const fields = entry as Record<string, unknown>;
  for (const key of ["name", "username", "group", "description"]) {
    if (fields[key] != null && typeof fields[key] !== "string") throw new Error(`Invalid device ${key}.`);
  }
  const host = entry.host.trim();
  const device: ProfileFields = { host, name: String(fields.name ?? "").trim() || host, group: String(fields.group ?? "").trim(),
    protocol: readProtocol(fields.protocol), username: String(fields.username ?? "").trim(), port: profilePort(fields.port) };
  if (typeof fields.description === "string") device.description = fields.description.trim();
  if (fields.terminal != null) device.terminal = readTerminalPreferences(fields.terminal);
  if (fields.logon != null) device.logon = readLogon(fields.logon);
  if (fields.logging != null) device.logging = readLogging(fields.logging);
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

export function buildDeviceBackup(profiles: readonly Profile[], redact = false): string {
  const devices = profiles.map(({ id: _id, credentialId: _credentialId, username, options, ...fields }) => {
    if (!redact) return { ...fields, username, options };
    if (!options) return fields;
    const { identityFile: _identity, certificateFile: _certificate, jumpHost: _jump, ...transferable } = options;
    return { ...fields, options: transferable };
  });
  return JSON.stringify({ version: 1, devices }, null, 2);
}

export function parseDevices(text: string, filename: string): DeviceImport {
  const content = text.replace(/^\uFEFF/, "");
  if (filename.toLowerCase().endsWith(".xml")) return parseSettingsExport(content);
  const plain = (devices: ProfileFields[]): DeviceImport => ({ devices, logins: [], bindings: devices.map(() => null) });
  if (filename.toLowerCase().endsWith(".json")) {
    const backup: unknown = JSON.parse(content);
    if (typeof backup !== "object" || backup === null || !("devices" in backup)
      || !Array.isArray(backup.devices) || !("version" in backup) || backup.version !== 1) {
      throw new Error("Choose a Switchyard device backup with version 1.");
    }
    return plain(backup.devices.map(readBackupDevice));
  }
  const [header, ...rows] = parseDelimited(content, filename.toLowerCase().endsWith(".tsv") ? "\t" : ",");
  const columns = header?.map((cell) => cell.trim().toLowerCase()) ?? [];
  if (!columns.includes("host")) throw new Error("The first row must contain a host column.");
  const lookup = (column: string) => columns.indexOf(column);
  return plain(rows.map((row, index) => {
    if (row.length !== columns.length) throw new Error(`Device row ${index + 2} has the wrong number of columns.`);
    const get = (column: string) => row[lookup(column)]?.trim() ?? "";
    return readBackupDevice({ host: get("host"), name: get("name"), username: get("username"), group: get("group"), port: get("port"), protocol: get("protocol"), description: get("description") });
  }));
}
