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
- **Add device** saves a named profile. Use `/` between folder names, for example `Lab / Switches`, or use **New folder** and **New subfolder**. A folder's action button can connect every device in it and its subfolders, add a device there, rename the folder, or remove an empty folder.
- Search by device name, folder, host, or username. End the search with `/` to match folders only and show their contents, for example `switch/`. Use **Refresh** to reload saved profiles. Choose **Alphabetical**, **Natural order**, or **Manual order**. In manual mode the arrow buttons reorder siblings. Folder expansion and manual ordering are remembered locally.
- **Manage devices** can select individual profiles or all visible profiles in a folder, then open them or change their folder, username, and port together. The edit dialog applies only the fields you select.
- Open multiple tabs and switch between them. Disconnect to keep the terminal output on screen, or close the tab. Reconnect starts a fresh terminal.

Leave **Username** and **Port** blank to use OpenSSH defaults or values defined in your SSH config. An existing config alias can supply an identity file or jump host. The app prompts for unknown host keys in the terminal. Compare the displayed fingerprint with a trusted copy before accepting. Manual connections prompt for passwords and key passphrases in the terminal.

- **SFTP** opens from a device's transfer## Development checks

```sh
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

`npm run dev` runs a browser preview for frontend work. Its device list uses browser storage and its SSH sessions require the desktop app.

## Set up release automation

1. Create `develop` from `main` if it does not already exist, and enable GitHub Actions.
2. Create a fine-grained personal access token scoped to `SpawnInsane/switchyard-ssh` with **Contents** read and write access. The token owner must be able to push automation commits to `develop` under the repository's branch rules.
3. Add the token under **Settings → Secrets and variables → Actions** as `RELEASE_SYNC_TOKEN`.

## Development and releases

1. Create feature and fix branches from `develop`. Use Conventional Commit messages, add user-facing changes to [`body.md`](body.md), and open pull requests against `develop`. If you squash a feature PR, give the squash commit a Conventional Commit title.
2. Merge into `develop`. [Develop prerelease](.github/workflows/develop-prerelease.yml) updates the version metadata and publishes a GitHub prerelease such as `v0.1.0-rc.1`.
3. To publish a stable release, open a pull request from this repository's `develop` branch into `main`. Wait for [Sync release version](.github/workflows/sync-release-version.yml) to succeed and confirm the PR includes the expected stable version in [`src/version.json`](src/version.json). Merge the PR using **Create a merge commit**.
4. [Bump version](.github/workflows/bumpversion.yml) verifies the checked-in version and publishes the stable GitHub release. It resets `body.md` on `develop` if the file still matches the released copy. The initial creation of `main` skips this job.

## Version rules

| Change | Automatic bump |
| --- | --- |
| A `feat:` commit | Minor |
| A breaking change marked with `!` or a `BREAKING CHANGE:` footer | Minor |
| Other changes | Patch |

For an explicitly requested major release, put the target major number on its own line in `.github/release-major-version`, such as `1` for `v1.0.0`. Remove that file after the stable release. With no stable tags, versioning starts from `v0.0.0`.

The workflows track the GitHub release tag in `src/version.json`. Keep [`AGENTS.md`](AGENTS.md) with the repository's branch and release instructions.

### Desktop downloads

Each release and prerelease includes a Windows x64 NSIS `-setup.exe`, a universal macOS `.dmg` for Intel and Apple silicon, and a Linux x64 `.AppImage`. The native installers use the numeric part of the release tag as their version. Windows installers are unsigned, and macOS packages are not notarized.

To build packages without creating a release, run **Build desktop installers** from the repository's **Actions** tab after the workflow is available on the default branch. Download the packages from that run's **Artifacts** section. Manual builds use the Tauri version checked in on the selected branch.

## Verify version automation changes

Run the version calculator tests with Node.js.

```sh
node --test .github/scripts/calculate-release-version.test.cjs
```
 icon or the protocol selector in Quick connect. It uses the system `sftp` client and opens a separate connection.
- **Layout** tiles terminals in columns or rows. **Active sessions** filters open tabs and supports batch disconnect or close. Save snapshots from this panel to open the same sessions and layout later.
- **Tools** opens local shells and serial consoles, searches and highlights terminal text, records raw session logs, exports selected text or scrollback, and opens a scratchpad. Use `Ctrl+Shift+F` on Linux or Windows and `Cmd+F` on macOS to search. Multiline clipboard paste is reviewed in a dialog before it reaches the terminal.
- **Terminal preferences** in the device editor or Quick connect can override the app's color scheme, font size, cursor, and scrollback. Set rows or columns to keep that dimension fixed when resizing. The SSH terminal type sets the remote `TERM` value while the app continues to use xterm.js.
- **Terminal settings** can reconnect to saved SSH and SFTP device tabs on startup. This is off by default. Temporary destinations, serial consoles, and local shells are left closed.
- Open **Tools → Credential vault** to save or update a login. In a saved device's editor, select it under **Saved login**. A vault login with a username takes precedence over the device username. With a blank vault username, Switchyard uses the device username.
- **Command library** saves reusable text in named folders and supports JSON backup and import. Review and edit a saved command before sending it to the active terminal. The composer can remember selected inputs for the lifetime of the current tab.
- **Import devices** accepts a Switchyard JSON backup or CSV/TSV with a header row. The `host` column is required. Optional columns are `name`, `username`, `port`, and `group`. **Export devices** saves a JSON backup.

The app stores device profiles in the operating system's application data directory. SSH options include identity and certificate paths, a jump host, keepalives, compression, agent and X11 forwarding, a SOCKS listener, and a local or remote TCP forward. Switchyard requests loopback listeners for forwards created in the app. Additional proxy and forwarding rules can come from your OpenSSH config. Authentication and host keys use your existing OpenSSH configuration, agent, and known-hosts files.

Session logging starts on demand. Open **Log file** in the status bar to see the path. A log records terminal output and can include commands or sensitive values that the remote terminal echoes. The byte inspector displays the most recent 4,096 received bytes of a tab. The serial console lists detected ports and lets you enter a device path manually. Your operating system must grant access to the selected port.

## Saved passwords

Passwords are stored in the operating system's credential store. Linux requires an unlocked Secret Service, such as GNOME Keyring or KWallet with Secret Service enabled. macOS uses Keychain and Windows uses Credential Manager. Device backups omit passwords and local vault references.

Saved passwords are for direct SSH or SFTP connections using password authentication and an OpenSSH client that supports SSH_ASKPASS. The host key must already be trusted. For a new device, use **Connect manually** or **Quick connect** to verify and accept its key first. Use a manual connection for jump hosts, keyboard-interactive or MFA, or SSH aliases that change the login prompt hostname.
