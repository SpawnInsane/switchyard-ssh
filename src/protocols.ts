import type { SessionKind } from "./desktop";

export interface ProtocolInfo {
  id: Exclude<SessionKind, "local" | "serial">;
  label: string;
  /** Port used when the device leaves it blank. */
  defaultPort: number;
  /** How the backend opens the connection. */
  transport: "openssh" | "tcp";
  /** The transport can carry a saved-credential password. */
  vault: boolean;
  hint: string;
}

/**
 * Transports a saved device or quick connection can use. Telnet and Raw TCP are
 * handled by the app; SSH and SFTP are handed to the system OpenSSH client.
 */
export const protocols: ProtocolInfo[] = [
  { id: "ssh", label: "SSH", defaultPort: 22, transport: "openssh", vault: true, hint: "OpenSSH client" },
  { id: "sftp", label: "SFTP", defaultPort: 22, transport: "openssh", vault: true, hint: "OpenSSH client" },
  { id: "telnet", label: "Telnet", defaultPort: 23, transport: "tcp", vault: false, hint: "Built-in Telnet" },
  { id: "raw", label: "Raw TCP", defaultPort: 23, transport: "tcp", vault: false, hint: "Built-in byte pipe" },
];

export function protocolInfo(kind: SessionKind): ProtocolInfo | null {
  return protocols.find((entry) => entry.id === kind) ?? null;
}

export function isTcpProtocol(kind: SessionKind): boolean {
  return protocolInfo(kind)?.transport === "tcp";
}

/**
 * Terminal emulations offered per transport. They select the `TERM` value sent
 * to the device; rendering is handled by xterm.js.
 */
export interface Emulation {
  value: string;
  label: string;
}

export const emulations: Emulation[] = [
  { value: "xterm-256color", label: "xterm (256 colors)" },
  { value: "xterm", label: "xterm" },
  { value: "vt100", label: "VT100" },
  { value: "vt102", label: "VT102" },
  { value: "vt220", label: "VT220" },
  { value: "vt320", label: "VT320" },
  { value: "ansi", label: "ANSI" },
  { value: "scoansi", label: "SCO ANSI" },
  { value: "linux", label: "Linux console" },
  { value: "dumb", label: "Dumb terminal" },
];

export function emulationLabel(value: string | null | undefined): string {
  return emulations.find((entry) => entry.value === value)?.label ?? "Default";
}

/** Emulations xterm.js cannot render are deliberately not offered. */
export const unsupportedEmulations = ["TN3270", "Wyse50", "Wyse60", "TVI910", "TVI925"] as const;

export function transportLabel(kind: SessionKind): string {
  switch (kind) {
    case "local": return "Local shell";
    case "serial": return "Serial";
    default: return protocolInfo(kind)?.label ?? kind.toUpperCase();
  }
}
