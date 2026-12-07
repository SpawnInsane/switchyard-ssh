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

- **Quick connect** opens a one-time connection using a hostname, IP address, or OpenSSH config alias. Select **SFTP** to start a separate file transfer session. Saved devices also have an SFTP button.
- **Add device** saves a named connection. Use a folder path such as `Lab / Switches` or create folders from the sidebar. Folder actions can connect all devices in a folder and its subfolders.
- Search by name, folder, host, or username. End a search with `/` to match folders. Use the sort control to switch between alphabetical, natural, and manual ordering.
- **Manage devices** lets you open multiple profiles or change their folder, username, or port in bulk. **Tools → Import devices** accepts a Switchyard JSON backup or CSV/TSV with a header row. The `host` column is required. Optional columns are `name`, `username`, `port`, and `group`. Use **Tools → Export devices** to save a JSON backup.

Leave **Username** and **Port** blank to use OpenSSH configuration or defaults. Profiles can specify identity and certificate paths, jump hosts, keepalives, compression, agent and X11 forwarding, and SOCKS or TCP forwards. App-configured forward listeners request loopback binding. OpenSSH configuration can supply additional forwarding rules. Verify unknown host fingerprints against a trusted source before accepting them in the terminal.

## Work with sessions

- Use **Layout** to switch between tabs, columns, and rows. **Active sessions** lets you filter sessions, disconnect or close them in bulk, and save snapshots of sessions and layout. Disconnecting keeps the output visible, while reconnecting starts a fresh terminal.
- **Tools → Terminal settings** can reopen saved SSH and SFTP device tabs at startup. This is off by default. Device and Quick connect terminal preferences can override appearance, scrollback, terminal size, and the SSH `TERM` value.
- **Tools** opens local shells and serial consoles, searches terminal output, inspects received bytes, saves transcripts, and opens a scratchpad. The serial console needs operating-system access to the selected port.
- **Tools → Command library** organizes reusable commands into folders and supports JSON backup and import. Review and edit a command in the composer before sending it. Multiline clipboard pastes also open a review dialog.
- **Tools → Start session log** records terminal output on demand. Select **Log file** in the status bar to see its path. Logs can contain commands or sensitive values echoed by the remote terminal.

## Save credentials

Open **Tools → Credential vault**, then select a saved login in the device editor. A username on the saved login takes precedence over the device username. Passwords are stored in the operating system credential store. Linux requires an unlocked Secret Service, macOS uses Keychain, and Windows uses Credential Manager. Device backups omit passwords and local vault references.

Saved passwords require a direct SSH or SFTP connection, a trusted host key, and an OpenSSH client with `SSH_ASKPASS` support. Use **Connect manually** or **Quick connect** when verifying a new host key or connecting through jump hosts, keyboard-interactive authentication, or MFA.

## Development checks

```sh
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --locked
node --test .github/scripts/calculate-release-version.test.cjs
```

Use `npm run dev` for the browser preview. It uses browser storage for device profiles. Connecting to devices requires the desktop app.

## Set up release automation

1. Create `develop` from `main` if needed and enable GitHub Actions.
2. Create a fine-grained personal access token scoped to this repository with **Contents** read and write access. The token owner needs permission to push automation commits to `develop`.
3. Add the token as `RELEASE_SYNC_TOKEN` under **Settings → Secrets and variables → Actions**.

## Development and releases

1. Branch from `develop`, use Conventional Commits, and add user-facing changes to [`body.md`](body.md). Open PRs against `develop`. If you squash a PR, use a Conventional Commit title.
2. After a PR merges into `develop`, [Develop prerelease](.github/workflows/develop-prerelease.yml) updates [`src/version.json`](src/version.json) and publishes a release candidate. See [GitHub Releases](https://github.com/SpawnInsane/switchyard-ssh/releases) for release notes.
3. For a stable release, open a PR from `develop` into `main`. Wait for [Sync release version](.github/workflows/sync-release-version.yml), confirm the expected tag in `src/version.json`, and merge using **Create a merge commit**.
4. [Bump version](.github/workflows/bumpversion.yml) verifies the checked-in version and publishes the stable release. It resets `body.md` on `develop` when the file still matches the released copy.

Feature commits and breaking-change markers trigger a minor bump. Other changes trigger a patch bump. With no stable tags, the calculator starts at `v0.0.0`. For an explicitly requested major release, add the target major number on its own line in `.github/release-major-version` and remove the file after release. GitHub release tags are tracked separately from local npm and Tauri package versions. See [`AGENTS.md`](AGENTS.md) for repository instructions.

## Security and license

Report vulnerabilities privately using the [security policy](SECURITY.md). Switchyard SSH is available under the [MIT License](LICENSE.md).
