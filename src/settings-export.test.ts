import { describe, expect, it } from "vitest";
import { parseSettingsExport } from "./settings-export";
import { parseDevices } from "./workspace";

const session = (name: string, fields: Record<string, string>, description: string[] = []) => `
      <key name="${name}">
        <dword name="Is Session">1</dword>
        <string name="Protocol Name">${fields["Protocol Name"] ?? "SSH2"}</string>
        <string name="Hostname">${fields.Hostname ?? ""}</string>
        <string name="Username">${fields.Username ?? ""}</string>
        <dword name="${fields["Protocol Name"] === "Telnet" ? "Port" : "[SSH2] Port"}">${fields.Port ?? ""}</dword>
        <string name="Firewall Name">${fields["Firewall Name"] ?? "None"}</string>
        <string name="Identity Filename V2">${fields["Identity Filename V2"] ?? ""}</string>
        ${fields.Compression ? `<dword name="Compression">${fields.Compression}</dword>` : ""}
        ${fields["Agent Forwarding"] ? `<dword name="Agent Forwarding">${fields["Agent Forwarding"]}</dword>` : ""}
        <array name="Description">${description.map((line) => `<string>${line}</string>`).join("")}</array>
      </key>`;

const exportFile = (sessions: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!-- Settings export -->
<Config version="3.0">
  <string name="Product Version">Version 9.6.4 (x64 build 3695)</string>
  <key name="Security">
    <string name="Passphrase">03:secret</string>
  </key>
  <key name="Sessions">
    <key name="Lab">
      <key name="Core">
${session("router-01", { Hostname: "10.0.0.1", Username: "admin", Port: "22" }, ["Primary router", "Second line"])}
${session("console", { "Protocol Name": "Telnet", Hostname: "10.0.0.2", Username: "", Port: "23" })}
      </key>
${session("edge", { Hostname: "edge.example.com", Username: "operator", Port: "2222" })}
    </key>
${sessions}
  </key>
</Config>`;

describe("settings exports", () => {
  it("imports nested folders, transports, ports and descriptions", () => {
    const [router, console, edge] = parseSettingsExport(exportFile(""));
    expect(router).toMatchObject({
      name: "router-01",
      group: "Lab/Core",
      protocol: "ssh",
      host: "10.0.0.1",
      username: "admin",
      port: 22,
      description: "Primary router; Second line",
    });
    expect(console).toMatchObject({ name: "console", protocol: "telnet", port: 23, group: "Lab/Core", username: "" });
    expect(edge).toMatchObject({ name: "edge", group: "Lab", port: 2222 });
  });

  it("never carries password material into a profile", () => {
    const [router] = parseSettingsExport(exportFile(""));
    expect(JSON.stringify(router)).not.toMatch(/Passphrase|secret|Password/);
  });

  it("skips template sessions, unsupported transports and hostless sessions", () => {
    const devices = parseSettingsExport(exportFile(`
      <key name="Default">
        <dword name="Is Session">1</dword>
        <string name="Protocol Name">SSH2</string>
        <string name="Hostname"></string>
      </key>
${session("rdp-box", { Hostname: "10.0.0.9", "Protocol Name": "RDP" })}
${session("serial-box", { Hostname: "10.0.0.10", "Protocol Name": "Serial" })}
${session("empty-host", { Hostname: "" })}`));
    expect(devices.map((device) => device.name)).toEqual(["router-01", "console", "edge"]);
  });

  it("turns a session jump host into an OpenSSH hop", () => {
    const devices = parseSettingsExport(exportFile(`
      <key name="Prod">
${session("web", { Hostname: "web.example.com", Username: "deploy", "Firewall Name": "Session:Lab/Core/router-01" })}
      </key>`));
    const web = devices.find((device) => device.name === "web");
    expect(web?.options?.jumpHost).toBe("admin@10.0.0.1");
    const edge = devices.find((device) => device.name === "edge");
    expect(edge?.options).toBeUndefined();
  });

  it("leaves unknown or named firewall references blank", () => {
    const devices = parseSettingsExport(exportFile(`
      <key name="Prod">
${session("web", { Hostname: "web.example.com", "Firewall Name": "Session:Missing/session" })}
${session("db", { Hostname: "db.example.com", "Firewall Name": "Corporate VPN" })}
      </key>`));
    for (const device of devices.filter((entry) => entry.name === "web" || entry.name === "db")) {
      expect(device.options?.jumpHost ?? "").toBe("");
    }
  });

  it("keeps the deepest folders when a path exceeds 60 characters", () => {
    const long = ["Minnesota", "Currie", "Commercial", "PON", "OLT-01", "Very Long Site Name Here"];
    const xml = `<?xml version="1.0"?><Config version="3.0"><key name="Sessions">${long.reduce(
      (open, folder) => `${open}<key name="${folder}">`, "")}${session("olt", { Hostname: "10.1.1.1" })}${"</key>".repeat(long.length)}</key></Config>`;
    const [device] = parseSettingsExport(xml);
    expect([...(device.group ?? "")].length).toBeLessThanOrEqual(60);
    expect(device.group?.endsWith("Very Long Site Name Here")).toBe(true);
  });

  it("decodes entities and reads identity file and forwarding settings", () => {
    const xml = `<?xml version="1.0"?>
    <Config version="3.0"><key name="Sessions">
      <key name="R&amp;D &quot;lab&quot;">
        <dword name="Is Session">1</dword>
        <string name="Protocol Name">SSH2</string>
        <string name="Hostname">core.example.com</string>
        <string name="Identity Filename V2">\${VDS_SSH_DATA_PATH}/id_ed25519</string>
        <dword name="[SSH2] Port">22</dword>
        <dword name="Compression">1</dword>
        <dword name="Agent Forwarding">1</dword>
      </key>
    </key></Config>`;
    const [device] = parseSettingsExport(xml);
    expect(device.name).toBe("R&D \"lab\"");
    expect(device.options).toMatchObject({ identityFile: "~/id_ed25519", compression: true, forwardAgent: true });
  });

  it("rejects files that are not settings exports", () => {
    expect(() => parseSettingsExport(`<?xml version="1.0"?><config/>`)).toThrow(/settings export/);
    expect(() => parseSettingsExport(`<Config version="3.0"><key name="Sessions"><key name="x"></key></Config>`)).toThrow(/unclosed|mismatched/i);
    expect(() => parseSettingsExport(`<Config version="3.0"><key name="Sessions"></key></Config>`)).toThrow(/no SSH/);
  });

  it("reads exports that store values in attributes and ignores empty folders", () => {
    const xml = `<?xml version="1.0"?><Config version="3.0"><key name="Sessions">
      <key name="Empty" />
      <key name="Edge">
        <dword name="Is Session" value="1"/>
        <string name="Protocol Name" value="SSH2"/>
        <string name="Hostname" value="edge.example.com"/>
        <dword name="[SSH2] Port" value="2222"/>
      </key>
    </key></Config>`;
    expect(parseSettingsExport(xml)).toEqual([expect.objectContaining({ host: "edge.example.com", port: 2222, protocol: "ssh" })]);
  });

  it("is reached through the device import dispatcher", () => {
    const [device] = parseDevices(exportFile(""), "export.xml");
    expect(device.host).toBe("10.0.0.1");
  });
});
