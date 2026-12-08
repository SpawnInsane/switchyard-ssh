# Security policy

## Reporting a vulnerability

Report suspected vulnerabilities privately to the repository owner, SpawnInsane. Use **Security → Report a vulnerability** on GitHub if private vulnerability reporting is available. Include the affected version or commit, your operating system, the conditions needed to reproduce the issue, and the security impact. Redact passwords, private keys, tokens, and sensitive terminal output from attachments. Keep reports private while the issue is being investigated.

## Scope and trust boundaries

Switchyard SSH is a local Tauri desktop app. Its frontend invokes a Rust backend that opens SSH, SFTP, local shell, and serial sessions. The app uses the system OpenSSH tools and credential store. Remote terminal output, imported device profiles and command libraries, and inputs to desktop IPC cross trust boundaries.

## Security expectations

- Preserve OpenSSH host verification. Manual connections show host key prompts in the terminal. Saved logins ask the operator to verify an unknown host key in a separate dialog, then let OpenSSH record the accepted key. The host key prompt receives only a confirmation response. The password is reserved for the expected password prompt after OpenSSH verifies the host. Reject changed host keys.
- Store saved passwords in the operating system credential store. Device exports should omit passwords and local vault references. Selected-device exports omit usernames, identity and certificate paths, and jump hosts by default. Connection defaults must omit vault references and destination hosts. Keep passwords out of application logs and error messages. Raw session logs can contain sensitive text echoed by the remote host.
- Keep destination and profile data separate from command options. Imported commands and remote terminal output should never trigger local execution on their own. Commands sent from the library should go to the session selected by the operator. Context menus must bind command review and paste to the clicked terminal and show the destination before sending input.
- Limit file writes to destinations the operator selected or to application-managed storage. Keep app-configured forwards bound to loopback. OpenSSH configuration can supply additional forwarding rules.
- Dragging a selection must move only the selected saved profiles and the contents of selected folders. Reject moves into a selected folder’s descendants or into a conflicting folder path. Validate the full move before writing profile changes.
- Folder deletion requires confirmation and is limited to the selected folder and its descendants. Check the confirmed set of saved-device IDs against current storage before deleting any profiles.

Report issues that could expose credentials, bypass host verification, execute commands without authorization, redirect input to the wrong session, write outside an intended path, or compromise release artifacts. Include the attacker-controlled input, required user interaction, and affected assets when describing impact.

## Release automation

Scope the release automation credential to this repository. Restrict write access to `main` and `develop`, and protect the release workflows and their helper script through code review. See [repository setup](.github/SETUP.md) for the release credential and branch requirements.

Installer build jobs use read-only repository permissions and no release or platform signing secrets. The release jobs attach the resulting artifacts using their scoped GitHub Actions token. Windows installers have no Authenticode signature, and macOS packages have no Developer ID signature or notarization.
