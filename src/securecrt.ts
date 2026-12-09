import type { ProfileFields, SshOptions } from "./desktop";

/**
 * Reads a SecureCRT "Export Settings" file (an XML document rooted at
 * `<VanDyke>`) into Switchyard device profiles.
 *
 * Only connection identity is imported: session name, folder, transport, host,
 * user, port, description, identity file, and session jump hosts. Appearance
 * settings are ignored, and password material (`Password`, `Password V2`, and
 * the `Security` passphrase) is never read.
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
  // Saved descriptions are single-line, so join SecureCRT's line array with a separator.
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

/** Keep the deepest folders when a SecureCRT path is longer than the 60-character limit. */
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

export function parseSecureCrtExport(text: string): ProfileFields[] {
  const root = parseXml(text);
  if (root.name !== "VanDyke") throw new Error("Choose a SecureCRT settings export (an XML file with a VanDyke root).");
  const sessionsRoot = root.children.find((entry) => entry.name === "key" && entry.attributes.name === "Sessions");
  if (!sessionsRoot) throw new Error("This SecureCRT export has no Sessions folder.");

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

  const devices: { fields: ProfileFields; jump: string; key: string }[] = [];
  for (const session of sessions) {
    const protocol = protocols[value(session.node, "Protocol Name").toLowerCase()];
    const host = clean(value(session.node, "Hostname"));
    if (!protocol || !host || !validHost(host)) continue;
    const portText = value(session.node, "[SSH2] Port", "[SSH1] Port", "[Telnet] Port", "[Raw] Port", "Port");
    const port = Number.parseInt(portText, 10);
    const user = clean(value(session.node, "Username"));
    const identity = clean(value(session.node, "Identity Filename V2", "Identity Filename"))
      .replace(/^\$\{VDS_SSH_DATA_PATH\}/i, "~");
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
      jump: value(session.node, "Firewall Name"),
      fields: {
        name: clamp(session.name, 80) || clamp(host, 80),
        group: folderPath(session.folders),
        protocol,
        host,
        username: usernamePattern.test(user) && !user.startsWith("-") ? user : "",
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
    throw new Error("This SecureCRT export has no SSH, SFTP, Telnet, or Raw TCP sessions with a host name.");
  }
  return devices.map(({ fields }) => {
    const options = fields.options;
    if (options && (options.identityFile || options.jumpHost || options.compression || options.forwardAgent)) return fields;
    const { options: _options, ...rest } = fields;
    return rest;
  });
}
