import type { ProfileFields, SshOptions } from "./desktop";

/**
 * Reads a settings export (an XML document rooted at the format's own tag)
 * into Switchyard device profiles.
 *
 * Connection identity (session name, folder, transport, host, user, port,
 * description, identity file, and session jump hosts) becomes devices. Saved
 * logins from the export's `Credentials` folder and from sessions with their own
 * saved password become `SettingsLogin` entries, and every session that points
 * at one is bound to it so the import can attach the vault credential.
 *
 * Password material is carried out as export ciphertext only: `parseSettingsExport`
 * never decrypts, and the ciphertext never reaches a profile. Appearance settings
 * are ignored.
 */

interface XmlNode {
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const namedEntities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };

function decode(value: string) {
  return value.replace(/&(#[xX][0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return namedEntities[body] ?? match;
  });
}

const attributePattern = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function parseAttributeText(source: string) {
  const attributes: Record<string, string> = {};
  for (const match of source.matchAll(attributePattern)) {
    attributes[match[1]] = decode(match[2] ?? match[3] ?? "");
  }
  return attributes;
}

function parseXml(text: string): XmlNode {
  const source = text.replace(/^\uFEFF/, "");
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let index = 0;
  let nodes = 0;

  const pushText = (value: string) => {
    if (stack.length && value) stack[stack.length - 1].text += decode(value);
  };

  while (index < source.length) {
    const open = source.indexOf("<", index);
    if (open === -1) {
      pushText(source.slice(index));
      break;
    }
    pushText(source.slice(index, open));

    if (source.startsWith("<!--", open)) {
      const end = source.indexOf("-->", open + 4);
      if (end === -1) throw new Error("This XML file has an unterminated comment.");
      index = end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", open)) {
      const end = source.indexOf("]]>", open + 9);
      if (end === -1) throw new Error("This XML file has an unterminated character data block.");
      if (stack.length) stack[stack.length - 1].text += source.slice(open + 9, end);
      index = end + 3;
      continue;
    }
    if (source.startsWith("<?", open) || source.startsWith("<!", open)) {
      const end = source.indexOf(">", open + 2);
      if (end === -1) throw new Error("This XML file has an unterminated declaration.");
      index = end + 1;
      continue;
    }
    if (source.startsWith("</", open)) {
      const end = source.indexOf(">", open + 2);
      if (end === -1) throw new Error("This XML file has an unterminated closing tag.");
      const name = source.slice(open + 2, end).trim();
      const node = stack.pop();
      if (!node || node.name !== name) throw new Error("This XML file has mismatched closing tags.");
      index = end + 1;
      continue;
    }

    // Opening tag: scan forward, honouring quoted attribute values.
    let cursor = open + 1;
    let quote = "";
    while (cursor < source.length) {
      const character = source[cursor];
      if (quote) {
        if (character === quote) quote = "";
      } else if (character === "\"" || character === "'") {
        quote = character;
      } else if (character === ">") {
        break;
      }
      cursor++;
    }
    if (cursor >= source.length) throw new Error("This XML file has an unterminated tag.");
    const body = source.slice(open + 1, cursor);
    const selfClosing = body.endsWith("/");
    const tag = selfClosing ? body.slice(0, -1) : body;
    const name = tag.match(/^[^\s/>]+/)?.[0] ?? "";
    if (!name) throw new Error("This XML file has malformed tags.");
    if (stack.length === 0 && root) throw new Error("This XML file has more than one root element.");
    if (++nodes > 500_000) throw new Error("This XML file is too large to import.");
    const node: XmlNode = { name, attributes: parseAttributeText(tag.slice(name.length)), children: [], text: "" };
    if (stack.length) stack[stack.length - 1].children.push(node);
    else root = node;
    if (!selfClosing) stack.push(node);
    index = cursor + 1;
  }

  if (stack.length) throw new Error("This XML file has unclosed tags.");
  if (!root) throw new Error("This XML file is empty.");
  return root;
}

/** Some exports write values as element text, others as a `value` attribute. */
function content(node: XmlNode) {
  return node.text.trim() || (node.attributes.value ?? "").trim();
}

function value(node: XmlNode, ...names: string[]) {
  for (const name of names) {
    const entry = node.children.find((child) => (child.name === "string" || child.name === "dword") && child.attributes.name === name);
    const text = entry ? content(entry) : "";
    if (text) return text;
  }
  return "";
}

function description(node: XmlNode) {
  const block = node.children.find((entry) => entry.name === "array" && entry.attributes.name === "Description");
  if (!block) return value(node, "Description");
  // Saved descriptions are single-line, so join the export's line array with a separator.
  return block.children.map((entry) => clean(content(entry))).filter(Boolean).join("; ");
}

const protocols: Record<string, ProfileFields["protocol"]> = {
  ssh: "ssh", ssh1: "ssh", ssh2: "ssh", sftp: "sftp", telnet: "telnet", raw: "raw", "raw tcp": "raw",
};

const templateSessions = new Set(["default", "default_localshell", "default_rdp"]);

const hostnamePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,252}$/;
const usernamePattern = /^[A-Za-z0-9_.@-]{1,128}$/;

function validHost(host: string) {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (bare.includes(":") && /^[0-9A-Fa-f:]+(%[A-Za-z0-9_.-]+)?$/.test(bare)) return true;
  return hostnamePattern.test(host);
}

/** Strip control characters and surrounding whitespace that profile fields reject. */
function clean(value: string, keepNewlines = false) {
  const escaped = keepNewlines
    ? value.replace(/[\u0000-\u0009\u000B-\u001f\u007f]/g, "")
    : value.replace(/[\u0000-\u001f\u007f]/g, "");
  return escaped.trim();
}

function clamp(value: string, limit: number) {
  const characters = [...value];
  return characters.length > limit ? characters.slice(0, limit).join("") : value;
}

/** Keep the deepest folders when an export path is longer than the 60-character limit. */
function folderPath(segments: string[]) {
  const parts = segments.map((segment) => clamp(clean(segment.replace(/\//g, "-")), 60)).filter(Boolean);
  let text = parts.join("/");
  while (parts.length > 1 && [...text].length > 60) {
    parts.shift();
    text = parts.join("/");
  }
  return clamp(text, 60);
}

interface ExportedSession {
  name: string;
  folders: string[];
  key: string;
  node: XmlNode;
}

function isSession(node: XmlNode) {
  return value(node, "Is Session") === "1" || Boolean(value(node, "Hostname"));
}

/** A saved login a settings export carries, before it reaches the vault. */
export interface SettingsLogin {
  /** Export-internal reference used to bind sessions to this login. */
  key: string;
  /** Label the credential vault shows. */
  name: string;
  username: string;
  /** `03:`/`02:` ciphertext of the saved password, or "" when none is stored. */
  secret: string;
  /** True for the export's shared Credentials store, false for a password one
   * session saved for itself. */
  shared: boolean;
}

export interface DeviceImport {
  devices: ProfileFields[];
  logins: SettingsLogin[];
  /** One entry per device: the login key it uses, or null. */
  bindings: (string | null)[];
}

/** Exports write `Password V2` values as `03:<hex>` or `02:<hex>`. */
const ciphertextPattern = /^(02|03)(:[0-9a-f]{32,8192})$/i;

function ciphertext(node: XmlNode) {
  const text = clean(value(node, "Password V2"));
  return ciphertextPattern.test(text) ? text.toLowerCase() : "";
}

/**
 * Saved logins live in the `Credentials` folder of the export. Each
 * entry is a session-shaped config whose name is the credential title sessions
 * point at through `Credential Title`.
 */
function exportedCredentials(root: XmlNode) {
  const folder = root.children.find((entry) => entry.name === "key" && entry.attributes.name === "Credentials");
  if (!folder) return [];
  const found: { name: string; username: string; secret: string }[] = [];
  const walk = (node: XmlNode) => {
    for (const entry of node.children) {
      if (entry.name !== "key") continue;
      const name = clean(entry.attributes.name ?? "");
      if (!name) continue;
      if (entry.children.some((child) => child.name === "key")) {
        walk(entry);
        continue;
      }
      found.push({ name, username: clean(value(entry, "Username")), secret: ciphertext(entry) });
    }
  };
  walk(folder);
  return found;
}

export function parseSettingsExport(text: string): DeviceImport {
  const root = parseXml(text);
  const sessionsRoot = root.children.find((entry) => entry.name === "key" && entry.attributes.name === "Sessions");
  if (!sessionsRoot) throw new Error("Choose a settings export file: this XML document has no Sessions folder.");

  const sessions: ExportedSession[] = [];
  const walk = (node: XmlNode, folders: string[]) => {
    for (const entry of node.children) {
      if (entry.name !== "key") continue;
      const name = clean(entry.attributes.name ?? "");
      if (!name || templateSessions.has(name.toLowerCase())) continue;
      if (isSession(entry)) sessions.push({ name, folders, key: [...folders, name].join("/"), node: entry });
      else walk(entry, [...folders, name]);
    }
  };
  walk(sessionsRoot, []);

  const logins: SettingsLogin[] = [];
  const byTitle = new Map<string, SettingsLogin>();
  for (const credential of exportedCredentials(root)) {
    // Only entries the vault can actually store are worth binding to: without a
    // password there is nothing to import. A blank username is allowed — the
    // device username is used at connect time.
    if (!credential.secret) continue;
    const title = credential.name.toLowerCase();
    if (byTitle.has(title)) continue;
    const login: SettingsLogin = {
      key: `credential:${title}`,
      name: credential.name,
      username: usernamePattern.test(credential.username) ? credential.username : "",
      secret: credential.secret,
      // The export's Credentials store is shared: sessions only reference it.
      shared: true,
    };
    logins.push(login);
    byTitle.set(title, login);
  }

  const devices: { fields: ProfileFields; jump: string; key: string; binding: string | null }[] = [];
  for (const session of sessions) {
    const protocol = protocols[value(session.node, "Protocol Name").toLowerCase()];
    const host = clean(value(session.node, "Hostname"));
    if (!protocol || !host || !validHost(host)) continue;
    const portText = value(session.node, "[SSH2] Port", "[SSH1] Port", "[Telnet] Port", "[Raw] Port", "Port");
    const port = Number.parseInt(portText, 10);
    const user = clean(value(session.node, "Username"));
    const sessionUser = usernamePattern.test(user) && !user.startsWith("-") ? user : "";
    const identity = clean(value(session.node, "Identity Filename V2", "Identity Filename"))
      .replace(/^\$\{VDS_SSH_DATA_PATH\}/i, "~");

    // A session either points at a saved credential or carries its own password;
    // the credential title wins when both are present, as it does in the client.
    const title = clean(value(session.node, "Credential Title")).toLowerCase();
    let login = title ? byTitle.get(title) : undefined;
    const secret = ciphertext(session.node);
    if (!login && secret && value(session.node, "Session Password Saved") !== "0") {
      login = {
        key: `session:${session.key}`,
        name: clamp(session.name, 80) || sessionUser,
        username: sessionUser,
        secret,
        // A password only this session saved belongs with the session.
        shared: false,
      };
      logins.push(login);
    }

    const options: SshOptions = {
      identityFile: identity.length <= 4096 && !identity.includes("\"") ? identity : "",
      certificateFile: "",
      jumpHost: "",
      keepAlive: null,
      socksPort: null,
      compression: value(session.node, "Compression") === "1",
      forwardAgent: value(session.node, "Agent Forwarding") === "1",
      forwardX11: false,
      tcpForward: null,
    };
    devices.push({
      key: session.key,
      binding: login?.key ?? null,
      jump: value(session.node, "Firewall Name"),
      fields: {
        name: clamp(session.name, 80) || clamp(host, 80),
        group: folderPath(session.folders),
        protocol,
        host,
        username: login?.username || sessionUser,
        port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : null,
        description: clamp(clean(description(session.node)), 250),
        options,
      },
    });
  }

  // `Firewall Name` of `Session:<path>` points at another exported session.
  const byKey = new Map(devices.map((device) => [device.key.toLowerCase(), device]));
  for (const device of devices) {
    const reference = /^Session:(.+)$/i.exec(clean(device.jump));
    if (!reference) continue;
    const hop = byKey.get(reference[1].trim().toLowerCase());
    if (!hop) continue;
    device.fields.options!.jumpHost = hop.fields.username ? `${hop.fields.username}@${hop.fields.host}` : hop.fields.host;
  }

  if (!devices.length) {
    throw new Error("This export has no SSH, SFTP, Telnet, or Raw TCP sessions with a host name.");
  }
  return {
    devices: devices.map(({ fields }) => {
      const options = fields.options;
      if (options && (options.identityFile || options.jumpHost || options.compression || options.forwardAgent)) return fields;
      const { options: _options, ...rest } = fields;
      return rest;
    }),
    logins,
    bindings: devices.map(({ binding }) => binding),
  };
}
