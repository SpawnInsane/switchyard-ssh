import { describe, expect, it } from "vitest";
import { parseDevices, readTerminalPreferences } from "./workspace";

const backup = (device: Record<string, unknown>) => JSON.stringify({ version: 1, devices: [device] });

describe("device backups", () => {
  it("keeps protocol, logon actions and logging settings", () => {
    const [device] = parseDevices(backup({
      name: "Edge console",
      group: "Lab",
      host: "edge.example",
      protocol: "telnet",
      logon: {
        initialCommand: "show version",
        sendInitialCarriageReturn: true,
        expectSend: [{ expect: "Username:", send: "admin\r", timeoutMs: 5_000 }],
      },
      logging: {
        mode: "screen",
        filename: "%h-%Y%m%d.log",
        startOnConnect: true,
        timestamp: true,
        midnightRollover: true,
        uniqueName: false,
        append: false,
      },
    }), "devices.json").devices;
    expect(device.protocol).toBe("telnet");
    expect(device.logon?.expectSend[0]).toEqual({ expect: "Username:", send: "admin\r", timeoutMs: 5_000 });
    expect(device.logging?.mode).toBe("screen");
    expect(device.logging?.uniqueName).toBe(false);
  });

  it("defaults legacy backups to SSH", () => {
    const [device] = parseDevices(backup({ host: "core.example" }), "devices.json").devices;
    expect(device.protocol).toBe("ssh");
    expect(device.name).toBe("core.example");
  });

  it("accepts a protocol column in CSV imports and rejects unknown transports", () => {
    const [device] = parseDevices("host,protocol,port\nedge.example,telnet,2323\n", "devices.csv").devices;
    expect(device.protocol).toBe("telnet");
    expect(device.port).toBe(2323);
    expect(() => parseDevices("host,protocol\nedge.example,tn3270\n", "devices.csv")).toThrow(/protocol/i);
  });

  it("rejects oversized logon scripts", () => {
    const steps = Array.from({ length: 33 }, (_, index) => ({ expect: `p${index}`, send: "x" }));
    expect(() => parseDevices(backup({
      host: "core.example",
      logon: { initialCommand: "", sendInitialCarriageReturn: false, expectSend: steps },
    }), "devices.json")).toThrow(/32/);
  });
});

describe("terminal preferences", () => {
  it("accepts the extended emulation list", () => {
    expect(readTerminalPreferences({ term: "vt220" }).term).toBe("vt220");
    expect(readTerminalPreferences({ term: "dumb" }).term).toBe("dumb");
  });

  it("still rejects emulations the terminal cannot render", () => {
    expect(() => readTerminalPreferences({ term: "tn3270" })).toThrow(/terminal type/i);
  });
});
