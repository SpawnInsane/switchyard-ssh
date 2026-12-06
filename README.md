# Switchyard SSH

Switchyard SSH is a desktop prototype for connecting to routers, switches, firewalls, and other SSH hosts from Windows, macOS, and Linux. The app uses Rust, TypeScript, Tauri 2, and xterm.js.

## Run from source

Install Node.js 24 LTS with npm, a stable Rust toolchain, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your operating system. The desktop app also needs OpenSSH on your PATH. On Windows, enable the OpenSSH Client optional feature if `ssh -V` fails.

```sh
npm ci
npm run tauri dev
```

To build a desktop package for your current platform, run `npm run tauri build`. Tauri lists the platform-specific [packaging and signing requirements](https://v2.tauri.app/distribute/).

## Using the prototype

- **Quick connect** opens a one-time session. Enter a hostname, IP address, or existing OpenSSH config alias.
- **Add device** saves a named profile with an optional group. Search by name, group, address, or username. Click a saved device to open a session. Use its pencil button to edit or remove the profile.
- Open multiple tabs and switch between them. Disconnect to keep the terminal output on screen, or close the tab. Reconnect starts a fresh terminal.

Leave **Username** and **Port** blank to use OpenSSH defaults or values defined in your SSH config. An existing config alias can supply an identity file or jump host. The app prompts for unknown host keys in the terminal. Compare the displayed fingerprint with a trusted copy before accepting. Passwords and key passphrases are entered in the terminal and are never written to saved profiles.

The app stores device profiles in the operating system's application data directory. OpenSSH uses your existing configuration, agent, and known-hosts files. Session output lives in terminal scrollback for the lifetime of the tab.

## Development checks

```sh
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

`npm run dev` runs a browser preview for frontend work. Its device list uses browser storage and its SSH sessions require the desktop app.
