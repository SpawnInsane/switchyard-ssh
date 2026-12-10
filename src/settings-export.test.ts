import { describe, expect, it } from "vitest";
import { parseSettingsExport } from "./settings-export";
import { parseDevices } from "./workspace";

const session = (name: string, fields: Record<string, string>, description: string[] = []) => `
      <key name="${name}">
        <dword name="Is Session">1</dword>
        <string name="Protocol Name">${fields["Protocol Name"] ?? "SSH2"}</string>
        <string name="Hostname">${fields.Hostname ?? ""}</string>
        <string name="Username">${fields.Username ?? ""}</string>
        <string name="Credential Title">${fields["Credential Title"] ?? ""}</string>
        <string name="Password V2">${fields["Password V2"] ?? ""}</string>
        ${fields["Session Password Saved"] ? `<dword name="Session Password Saved">${fields["Session Password Saved"]}</dword>` : ""}
        <dword name="${fields["Protocol Name"] === "Telnet" ? "Port" : "[SSH2] Port"}">${fields.Port ?? ""}</dword>
        <string name="Firewall Name">${fields["Firewall Name"] ?? "None"}</string>
        <string name="Identity Filename V2">${fields["Identity Filename V2"] ?? ""}</string>
        ${fields.Compression ? `<dword name="Compression">${fields.Compression}</dword>` : ""}
        ${fields["Agent Forwarding"] ? `<dword name="Agent Forwarding">${fields["Agent Forwarding"]}</dword>` : ""}
        <array name="Description">${description.map((line) => `<string>${line}</string>`).join("")}</array>
      </key>`;

const credential = (name: string, fields: Record<string, string>) => `
      <key name="${name}">
        <string name="Username">${fields.Username ?? ""}</string>
        <string name="Credential Title">${fields["Credential Title"] ?? ""}</string>
        <string name="Password V2">${fields["Password V2"] ?? ""}</string>
      </key>`;

/** Structurally valid export ciphertext; this module never decrypts it. */
const secret = (seed: string) => `03:${seed.repeat(20)}`;

const exportFile = (sessions: string, credentials = "") => `<?xml version="1.0" encoding="UTF-8"?>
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
  <key name="Credentials">${credentials}
  </key>
</Config>`;

describe("settings exports", () => {
  it("imports nested folders, transports, ports and descriptions", () => {
    const [router, console, edge] = parseSettingsExport(exportFile("")).devices;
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

  it("never carries password material or the export passphrase into a profile", () => {
    const { devices } = parseSettingsExport(exportFile("", credential("Site login", { Username: "netops", "Password V2": secret("ab") })));
    for (const device of devices) {
      expect(JSON.stringify(device)).not.toMatch(/Passphrase|secret|Password|03:|02:/);
    }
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
${session("empty-host", { Hostname: "" })}`)).devices;
    expect(devices.map((device) => device.name)).toEqual(["router-01", "console", "edge"]);
  });

  it("turns a session jump host into an OpenSSH hop", () => {
    const devices = parseSettingsExport(exportFile(`
      <key name="Prod">
${session("web", { Hostname: "web.example.com", Username: "deploy", "Firewall Name": "Session:Lab/Core/router-01" })}
      </key>`)).devices;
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
      </key>`)).devices;
    for (const device of devices.filter((entry) => entry.name === "web" || entry.name === "db")) {
      expect(device.options?.jumpHost ?? "").toBe("");
    }
  });

  it("keeps the deepest folders when a path exceeds 60 characters", () => {
    const long = ["Minnesota", "Currie", "Commercial", "PON", "OLT-01", "Very Long Site Name Here"];
    const xml = `<?xml version="1.0"?><Config version="3.0"><key name="Sessions">${long.reduce(
      (open, folder) => `${open}<key name="${folder}">`, "")}${session("olt", { Hostname: "10.1.1.1" })}${"</key>".repeat(long.length)}</key></Config>`;
    const [device] = parseSettingsExport(xml).devices;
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
    const [device] = parseSettingsExport(xml).devices;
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
    expect(parseSettingsExport(xml).devices).toEqual([expect.objectContaining({ host: "edge.example.com", port: 2222, protocol: "ssh" })]);
  });

  it("is reached through the device import dispatcher", () => {
    const [device] = parseDevices(exportFile(""), "export.xml").devices;
    expect(device.host).toBe("10.0.0.1");
  });

  it("imports saved credentials and ties each session to the one it names", () => {
    const { devices, logins, bindings } = parseSettingsExport(exportFile(`
      <key name="Prod">
${session("web", { Hostname: "web.example.com", "Credential Title": "Site login" })}
${session("api", { Hostname: "api.example.com", "Credential Title": "site login", Username: "deploy" })}
      </key>`, credential("Datacenter core", { Username: "admin", "Credential Title": "Site login", "Password V2": secret("ef") })
      + credential("Site login", { Username: "netops", "Password V2": secret("ab") })));

    // The credential's own name — not the `Credential Title` field it carries — is what
    // sessions reference, matching how the client resolves the entry.
    expect(logins).toEqual([
      { key: "credential:datacenter core", name: "Datacenter core", username: "admin", secret: secret("ef"), shared: true },
      { key: "credential:site login", name: "Site login", username: "netops", secret: secret("ab"), shared: true },
    ]);

    const web = devices.find((device) => device.name === "web");
    const api = devices.find((device) => device.name === "api");
    expect(web?.username).toBe("netops");
    expect(api?.username).toBe("netops");
    expect(bindings[devices.indexOf(web!)]).toBe("credential:site login");
    expect(bindings[devices.indexOf(api!)]).toBe("credential:site login");
    expect(bindings.filter((binding) => binding !== null)).toHaveLength(2);
  });

  it("gives a session with its own saved password a login of its own", () => {
    const { devices, logins, bindings } = parseSettingsExport(exportFile(`
      <key name="Prod">
${session("app", { Hostname: "app.example.com", Username: "deploy", "Password V2": secret("cd"), "Session Password Saved": "1" })}
      </key>`));
    const app = devices.find((device) => device.name === "app");
    expect(logins).toEqual([{ key: "session:Prod/app", name: "app", username: "deploy", secret: secret("cd"), shared: false }]);
    expect(bindings[devices.indexOf(app!)]).toBe("session:Prod/app");
  });

  it("keeps a saved session password even when no username is stored", () => {
    const { devices, logins, bindings } = parseSettingsExport(exportFile(`
      <key name="Prod">
${session("cmts", { Hostname: "cmts.example.com", "Password V2": secret("cd"), "Session Password Saved": "1" })}
      </key>`));
    const cmts = devices.find((device) => device.name === "cmts");
    expect(logins).toEqual([{ key: "session:Prod/cmts", name: "cmts", username: "", secret: secret("cd"), shared: false }]);
    expect(bindings[devices.indexOf(cmts!)]).toBe("session:Prod/cmts");
  });

  it("leaves a session without a stored password unbound", () => {
    const { devices, logins, bindings } = parseSettingsExport(exportFile(`
      <key name="Prod">
${session("pubkey", { Hostname: "auth.example.com", Username: "deploy", "Session Password Saved": "0", "Password V2": secret("cd") })}
      </key>`));
    expect(logins).toEqual([]);
    expect(bindings.every((binding) => binding === null)).toBe(true);
    expect(devices.find((device) => device.name === "pubkey")?.username).toBe("deploy");
  });

  it("ignores password values that are not export ciphertext", () => {
    const { devices, logins } = parseSettingsExport(exportFile(`
      <key name="Prod">
${session("odd", { Hostname: "odd.example.com", Username: "deploy", "Password V2": "not-a-ciphertext" })}
      </key>`, credential("Broken", { Username: "netops", "Password V2": "03:zz" })));
    expect(logins).toEqual([]);
    expect(devices.find((device) => device.name === "odd")?.username).toBe("deploy");
  });
});
