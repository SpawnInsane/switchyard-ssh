# Switchyard SSH

Switchyard SSH is a desktop workspace for managing routers, switches, firewalls, and other hosts over SSH. It runs on Windows, macOS, and Linux and uses the system OpenSSH client for SSH and SFTP. The desktop backend is written in Rust with Tauri 2, and the TypeScript frontend uses xterm.js.

## Run from source

Install Node.js 24 with npm, a stable Rust toolchain, and the platform-specific [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). Put `ssh` and `sftp` on your PATH. On Windows, enable the OpenSSH Client optional feature if `ssh -V` fails.

```sh
npm ci
npm run tauri dev
```

To build desktop packages for your current platform, run `npm run tauri build`. See the [Tauri packaging and signing guide](https://v2.tauri.app/distribute/) for platform requirements.

## Connect and organize devices

- **Quick connect** opens a one-time connection using a hostname, IP address, or OpenSSH config alias. Select **SFTP** to start a separate file transfer session. Saved devices also have an SFTP button. Select **Save to device library** in Quick connect to create a profile and connect in one step.
- In the **Session Manager** sidebar, right-click the heading or blank space to create a top-level folder. Right-click any folder to add a subfolder, rename it, or move it. **Cut folder** and **Paste folder** also move a branch. **Delete folder** asks for confirmation before removing the folder and the saved devices inside it.
- Click a session or folder to select it. **Shift-click** selects the visible range. **Alt-click**, **Ctrl-click**, or **Command-click** toggles individual items. Drag the selection onto a folder, or onto the **Session Manager** heading to move it to the top level. In **Manual order**, drag sessions above or below a sibling, or drop folders along the top or bottom edge of a sibling to reorder them.
- Right-click a saved session or selection to connect, open SFTP, edit settings, move it, or export redacted profiles. **Shift+F10** opens the menu from the keyboard.
- Double-click a saved session or press **Enter** on it to connect. Click a folder’s arrow to expand or collapse it.
- **Add device** saves a named connection. Use a folder path such as `Lab / Switches` or create folders from the sidebar. Folder actions can connect all devices in a folder and its subfolders.
- Search by name, folder, host, username, or description. End a search with `/` to match folders. Use the sort control to switch between alphabetical, natural, and manual ordering.
- **Manage devices** lets you open multiple profiles or change their description, folder, username, or port in bulk. **Export selected** shares just the selected profiles and omits usernames, key paths, and jump hosts by default. **Tools → Import devices** accepts a Switchyard JSON backup or CSV/TSV with a header row. The `host` column is required. Optional columns are `name`, `username`, `port`, `group`, and `description`. Use **Tools → Export devices** to save a JSON backup.

Use **Tools → Connection defaults** to prefill SSH options and terminal preferences in Quick connect and new profiles. Leave **Username** and **Port** blank to use OpenSSH configuration or defaults. Profiles can specify identity and certificate paths, jump hosts, keepalives, compression, agent and X11 forwarding, and SOCKS or TCP forwards. App-configured forward listeners request loopback binding. OpenSSH configuration can supply additional forwarding rules. Verify unknown host fingerprints against a trusted source before accepting them in the terminal.

## Work with sessions

- Right-click a tab to clone, disconnect, reconnect, rename, save, or edit the session. Right-click terminal output to copy, review a clipboard paste, find text, or open the command library for that terminal.
- Use **Layout** to switch between tabs, columns, and rows. **Active sessions** lets you filter sessions, disconnect, reconnect, or close them in bulk, and clone or reorder a selected session. Disconnecting keeps the output visible. Reconnecting or cloning starts a fresh terminal.
- **Workspace snapshots** save your session definitions and tab or tile layout. Enter a new name to save, rename, or duplicate a snapshot. Select **Replace from current** to capture the current sessions and layout under the selected snapshot name. Select **Open on startup** to make that snapshot take precedence over reopening the last saved device tabs.
- **Tools → Terminal settings** can reopen saved SSH and SFTP device tabs at startup. This is off by default. Device and Quick connect terminal preferences can override appearance, scrollback, terminal size, and the SSH `TERM` value.
- **Tools** opens local shells and serial consoles, searches terminal output, inspects received bytes, saves transcripts, and opens a scratchpad. The serial console needs operating-system access to the selected port.
- **Tools → Command library** organizes reusable commands into folders and supports JSON backup and import. Right-click a saved command to review, edit, duplicate, or remove it. The composer shows the target terminal before sending. Multiline clipboard pastes also open a review dialog.
- **Tools → Start session log** records terminal output on demand. Select **Log file** in the status bar to see its path. Logs can contain commands or sensitive values echoed by the remote terminal.

## Save credentials

Open **Tools → Credential vault**, then select a saved login in the device editor. A username on the saved login takes precedence over the device username. Passwords are stored in the operating system credential store. Linux requires an unlocked Secret Service, macOS uses Keychain, and Windows uses Credential Manager. Device backups omit passwords and local vault references.

Saved passwords require a direct SSH or SFTP connection and an OpenSSH client with `SSH_ASKPASS` support. On first connection, compare the fingerprint in the host key dialog with a trusted source before selecting **Trust host key**. OpenSSH records the accepted key and continues the connection with the saved password. Use **Connect manually** or **Quick connect** for jump hosts, keyboard-interactive authentication, or MFA.

## Repository releases

See [repository setup](.github/SETUP.md) for configuring version automation and releasing from `develop` to `main`.

## Security and license

Report vulnerabilities privately using the [security policy](SECURITY.md). Switchyard SSH is available under the [MIT License](LICENSE.md).
