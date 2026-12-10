# Switchyard SSH

Switchyard SSH is a desktop workspace for managing routers, switches, firewalls, and other hosts over SSH, Telnet, or raw TCP. It runs on Windows, macOS, and Linux and uses the system OpenSSH client for SSH and SFTP. The desktop backend is written in Rust with Tauri 2, and the TypeScript frontend uses xterm.js.

## Run from source

Install Node.js 24 with npm, a stable Rust toolchain, and the platform-specific [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). Put `ssh` and `sftp` on your PATH. On Windows, enable the OpenSSH Client optional feature if `ssh -V` fails.

```sh
npm ci
npm run tauri dev
```

Run the frontend unit tests with `npm test` and the backend tests with `cargo test` in `src-tauri`. To build desktop packages for your current platform, run `npm run tauri build`. See the [Tauri packaging and signing guide](https://v2.tauri.app/distribute/) for platform requirements.

## Connect and organize devices

- **Quick connect** opens a one-time connection using a hostname, IP address, or OpenSSH config alias. Choose **SSH**, **SFTP**, **Telnet**, or **Raw TCP**. Select **Save to device library** in Quick connect to create a profile and connect in one step.
- In the **Device Manager** sidebar, right-click the heading or blank space to create a top-level folder. Right-click any folder to expand or collapse it, add a subfolder, rename it, or move it. **Cut folder** and **Paste folder** also move a branch. **Delete folder** asks for confirmation before removing the folder and the saved devices inside it.
- Click a session or folder to select it. **Shift-click** selects the visible range. **Alt-click**, **Ctrl-click**, or **Command-click** toggles individual items. Drag the selection onto a folder, or onto the **Device Manager** heading to move it to the top level. Drag sessions above or below a sibling, or drop folders along the top or bottom edge of a sibling to reorder them; the saved order is yours and is remembered between launches. **Move up** and **Move down** in the right-click menu do the same from the keyboard. The desktop window turns off the operating system file-drop handler so that these in-app drags reach the webview on Windows; use **Tools → Import devices** rather than dropping files on the window.
- Drag the right edge of the **Device Manager** to set its width (double-click the edge or press **Enter** on it to go back to the default, arrow keys resize it from the keyboard). The toolbar buttons expand or collapse every folder and subfolder at once, switch the list to **compact** mode, where a session shows only its name, and **minimize** the whole panel to a narrow rail; the width, compact list, and minimized panel are remembered. Expand and collapse all are disabled while a search is active, since search shows every match open.
- Right-click a saved session or selection to connect, open SFTP, edit settings, move it, or export redacted profiles. **Shift+F10** opens the menu from the keyboard.
- Double-click a saved session or press **Enter** on it to connect. Click a folder’s arrow to expand or collapse it.
- **Add device** saves a named connection. Use a folder path such as `Lab / Switches` or create folders from the sidebar. Folder actions can connect all devices in a folder and its subfolders.
- Search by name, folder, host, username, description, or protocol. End a search with `/` to match folders.
- **Migrating from another SSH client**: **Tools → Import devices** also reads a settings export XML file. Session and folder names, SSH, SFTP, Telnet, and raw TCP transports, hosts, usernames, ports, descriptions, identity file paths, and session jump hosts carry over; identity paths written as `${VDS_SSH_DATA_PATH}` become `~/`. Saved logins come across too: an entry in the export's **Credentials** folder becomes a vault login, while a password that only one session stored stays with that session and is not added to the vault; every session is linked to the login it used. If the export was protected with a configuration passphrase, the import asks for it once and lets you skip the logins it cannot unlock. Passwords are decrypted in the app and written to the system credential store, never to the device library; re-importing the same export refreshes those logins instead of duplicating them. RDP, serial, local shell, and template sessions are skipped, empty folders are not created, and folder paths longer than 60 characters keep their deepest folders. Settings exports up to 32 MB import in one step.
- **Manage devices** lets you open multiple profiles or change their description, folder, username, or port in bulk. **Export selected** shares just the selected profiles and omits usernames, key paths, and jump hosts by default. **Tools → Import devices** accepts a Switchyard JSON backup or CSV/TSV with a header row. The `host` column is required. Optional columns are `name`, `username`, `port`, `group`, `description`, and `protocol` (`ssh`, `sftp`, `telnet`, or `raw`). Use **Tools → Export devices** to save a JSON backup.

Use **Tools → Connection defaults** to prefill SSH options and terminal preferences in Quick connect and new profiles. Leave **Username** and **Port** blank to use OpenSSH configuration or defaults. Telnet and raw TCP are built into Switchyard SSH; Telnet negotiates terminal type and window size, so resizing the window reaches the device. Profiles can specify identity and certificate paths, jump hosts (a comma-separated chain is allowed), keepalives, compression, agent and X11 forwarding, a SOCKS port, and TCP forwards. App-configured forward listeners request loopback binding. OpenSSH configuration can supply additional forwarding rules. Verify unknown host fingerprints against a trusted source before accepting them in the terminal.

## Updates

The status bar shows the installed version in the bottom-right corner. Select it, or **Tools → Check for updates**, to ask GitHub for the newest published release of this repository. **New version available** appears under the version when a newer release exists.

- Update checks contact `https://api.github.com/repos/SpawnInsane/switchyard-ssh/releases`. Nothing else is sent, and only release metadata is read.
- **Check for updates when Switchyard SSH starts** is on by default. Turn it off in the updates dialog to check only on demand.
- **Include pre-release and release-candidate versions** opts into `vX.Y.Z-rc.N` builds. Leave it off to follow stable releases only.
- **Install update** downloads the signed installer for your platform, verifies it against the update key built into the app, installs it in place, and restarts Switchyard SSH. It only runs after you confirm the download; nothing is downloaded or executed before that.
- **Release page** opens the GitHub release for a manual download instead.
- Each release publishes a signed `latest.json` next to the installers. Releases published before in-place updates existed have no manifest, so those builds offer only the release page.

## Work with sessions

- Right-click a tab to clone, disconnect, reconnect, rename, save, or edit the session. Right-click terminal output to copy, review a clipboard paste, find text, or open the command library for that terminal.
- Use **Layout** to switch between tabs, columns, and rows. **Active sessions** lets you filter sessions, disconnect, reconnect, or close them in bulk, and clone or reorder a selected session. Disconnecting keeps the output visible. Reconnecting or cloning starts a fresh terminal.
- **Workspace snapshots** save your session definitions and tab or tile layout. Enter a new name to save, rename, or duplicate a snapshot. Select **Replace from current** to capture the current sessions and layout under the selected snapshot name. Select **Open on startup** to make that snapshot take precedence over reopening the last saved device tabs.
- **Tools → Terminal settings** can reopen saved SSH and SFTP device tabs at startup. This is off by default. Device and Quick connect terminal preferences can override appearance, scrollback, terminal size, and the SSH `TERM` value.
- **Tools** opens local shells and serial consoles, searches terminal output, inspects received bytes, saves transcripts, and opens a scratchpad. The serial console needs operating-system access to the selected port.
- **Tools → Command library** organizes reusable commands into folders and supports JSON backup and import. Right-click a saved command to review, edit, duplicate, or remove it. The composer shows the target terminal before sending. Multiline clipboard pastes also open a review dialog.
- **Tools → Start session log** records terminal output on demand. Select **Log file** in the status bar to see its path. Logs can contain commands or sensitive values echoed by the remote terminal.
- **Command window** sends typed text or a saved command to the active session, the visible sessions, or every open session. It keeps a local history of what was sent.
- **Button bar** holds reusable buttons that send text to a chosen scope. Add, edit, or remove buttons from the button bar editor.
- **Tools → Print transcript** opens the active transcript as a printable page in your default viewer.
- **Tools → Keyword highlighting** keeps named keyword sets. Enabled sets colour matched text in every open terminal; each rule can set a colour, bold, reverse video, underline, blink, case sensitivity, and whether it is a regular expression. **Import .ini file** reads a keyword list from a `.ini` file, including its colours, styles, and regular expressions.
- **Tools → Known hosts** lists `~/.ssh/known_hosts` with key type and SHA-256 fingerprint, and can remove an entry. Removal leaves an audit comment instead of silently dropping the line.

## Automate logon and logging

Each saved device can carry logon actions and logging settings.

- **Initial command** is sent after the session connects. Enable **Send a carriage return after connecting** when the device needs an extra Enter first.
- **Expect / send steps** run in order against incoming output. Write one step per line as `expect => send`, optionally followed by `:: milliseconds` for the step timeout (100–60000, default 30 seconds). `\r` and `\n` are accepted in responses. Steps stop at the first timeout and report it in the terminal.
- **Logging** selects raw bytes or screen text, an optional file-name template (`%h` is the host; date tokens such as `%Y%m%d` work), timestamping, midnight rollover, unique names, and append mode. File names cannot contain folders or control characters; logs are written to the app log directory with owner-only permissions where the platform supports it. Logging starts automatically when **Start logging on connect** is enabled.

## Terminal emulation

Devices and quick connections can select an emulation: xterm with 256 colours (default), xterm, VT100, VT102, VT220, VT320, ANSI, SCO ANSI, the Linux console, and a dumb terminal. The selection sets the `TERM` value for SSH and the negotiated terminal type for Telnet. TN3270, Wyse, and TVI emulations are not implemented; use a client that supports them for those devices.

## Command line

The desktop app starts with no arguments. Headless switches operate on the same device library:

```sh
switchyard-ssh --list-sessions
switchyard-ssh --export devices.json --include 'Lab/*' --exclude '*scratch*'
switchyard-ssh --import devices.json
```

Filters match a device name, folder, or `folder/name` and support `*` and `?`. Exports never include passwords or local vault references. Set `SWITCHYARD_CONFIG_DIR` to point the headless switches at another device library. Run the executable from a terminal on Windows to see output.

## Save credentials

Open **Tools → Credential vault**, then select a saved login in the device editor. A username on the saved login takes precedence over the device username. Passwords are stored in the operating system credential store. Linux requires an unlocked Secret Service, macOS uses Keychain, and Windows uses Credential Manager. Device backups omit passwords and local vault references.

Saved passwords require a direct SSH or SFTP connection and an OpenSSH client with `SSH_ASKPASS` support. On first connection, compare the fingerprint in the host key dialog with a trusted source before selecting **Trust host key**. OpenSSH records the accepted key and continues the connection with the saved password. Use **Connect manually** or **Quick connect** for jump hosts, keyboard-interactive authentication, or MFA.

## Legacy host keys

Some older network devices present only an RSA host key signed with SHA-1 (`ssh-rsa`). Switchyard tries the modern host-key algorithms first and, only when the device offers nothing newer, retries once offering `ssh-rsa` so the connection can still be made; the host key fingerprint is still verified before any password is sent. Devices that present only DSA (`ssh-dss`) keys cannot be reached, because current OpenSSH no longer supports DSA.

## Repository releases

Changes flow through three branches:

1. Pull requests merge into `develop`.
2. `develop` merges into `pre-release`, which publishes a release candidate (`vX.Y.Z-rc.N`) and its signed installers. When a candidate already exists, a merged commit that calls for a version bump starts a new candidate line at `rc.1`: a `feat` or breaking commit (breaking changes are still capped at a minor bump) raises the minor version, and a `fix` raises the patch version. For example, a `feat` merged on top of `v0.3.0-rc.2` publishes `v0.4.0-rc.1`, a `fix` publishes `v0.3.1-rc.1`, and a merge without a `feat`/`fix` commit only raises the candidate number (`v0.3.0-rc.3`). The stable release that later promotes the candidate keeps that version. While an open `pre-release` → `main` pull request is waiting, that merge does **not** cut a new release candidate: the pre-release build stops at the version decision, so the release being promoted stays frozen. Finish or close the release pull request to start a new candidate.
3. `pre-release` merges into `main`, which publishes the stable release.

The `develop` → `pre-release` promotion pull request gets an AI review when the `OPENROUTER_API_KEY` repository secret is set; `OPENROUTER_MODEL` (repository variable) picks the OpenRouter model and defaults to `openrouter/auto`. The review is submitted as a GitHub review: blocking findings arrive as **changes requested** and fail the required `AI review` check, so the promotion stays blocked until a newer commit is reviewed and cleaned up. Every new commit triggers a fresh review, the previous bot review is dismissed, and a commit that was already reviewed is skipped. The `pre-release` → `main` release pull request is not reviewed again, because the candidate it promotes was already reviewed on the way into `pre-release`. Set `AI_REVIEW_ENFORCE=0` (repository variable) to keep the job advisory.

All three branches are protected: changes land through pull requests, commits must be signed, and force pushes are rejected. The **Branch flow** check is required, so `develop` only accepts feature branches, `pre-release` only accepts `develop`, and `main` only accepts `pre-release`. The release workflows keep the only bypass so they can commit version metadata and reset release notes.

See [repository setup](.github/SETUP.md) for the version automation and release secrets.

Releases also need the `TAURI_SIGNING_PRIVATE_KEY` repository secret: the updater private key that signs installers and the `latest.json` manifest. Without it the installer build fails rather than publishing an update that cannot be verified.

The release workflows also need `RELEASE_SYNC_TOKEN` (a fine-grained token with write access to this repository) to push version commits, and `RELEASE_GPG_KEY` (an armored OpenPGP private key) to sign them. GitHub does not sign commits created through its REST API, so the workflows import that key, which is registered on the maintainer account, and sign locally; commits keep `github-actions[bot]` as the author and the account as committer. Use a dedicated key for this, never the maintainer's personal signing key, and rotate it by registering a new key and replacing the secret.

## Security and license

Report vulnerabilities privately using the [security policy](SECURITY.md). Switchyard SSH is available under the [MIT License](LICENSE.md).
