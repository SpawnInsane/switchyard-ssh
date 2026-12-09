# Security policy

## Reporting a vulnerability

Report suspected vulnerabilities privately to the repository owner, SpawnInsane. Use **Security → Report a vulnerability** on GitHub if private vulnerability reporting is available. Include the affected version or commit, your operating system, the conditions needed to reproduce the issue, and the security impact. Redact passwords, private keys, tokens, and sensitive terminal output from attachments. Keep reports private while the issue is being investigated.

## Scope and trust boundaries

Switchyard SSH is a local Tauri desktop app. Its frontend invokes a Rust backend that opens SSH, SFTP, local shell, serial, Telnet, and raw TCP sessions. The app uses the system OpenSSH tools and credential store. Remote terminal output, imported device profiles and command libraries, logon automation text, keyword sets, button definitions, and inputs to desktop IPC cross trust boundaries.

## Security expectations

- Preserve OpenSSH host verification. Manual connections show host key prompts in the terminal. Saved logins ask the operator to verify an unknown host key in a separate dialog, then let OpenSSH record the accepted key. The host key prompt receives only a confirmation response. The password is reserved for the expected password prompt after OpenSSH verifies the host. Reject changed host keys.
- Store saved passwords in the operating system credential store. Device exports should omit passwords and local vault references. Selected-device exports omit usernames, identity and certificate paths, and jump hosts by default. Connection defaults must omit vault references and destination hosts. Keep passwords out of application logs and error messages. Raw session logs can contain sensitive text echoed by the remote host.
- Keep destination and profile data separate from command options. Imported commands and remote terminal output should never trigger local execution on their own. Commands sent from the library, command window, or button bar should go only to the sessions selected by the operator. Context menus must bind command review and paste to the clicked terminal and show the destination before sending input.
- Update checks read release metadata from `https://api.github.com/repos/SpawnInsane/switchyard-ssh/releases` and treat the response as display data only. Release pages only open for URLs under the project's `releases/` path.
- In-place updates require an explicit confirmation in the updates dialog. After confirmation the app downloads the installer over HTTPS from the release asset, verifies it against the updater public key compiled into the app, and aborts on any signature mismatch before running it. The updater private key exists only as a release secret, never in the repository or frontend.
- The optional AI review (`.github/workflows/ai-review.yml`) sends the `pre-release` → `main` pull request's diff, title, and description to OpenRouter and submits the model's answer as a pull-request review. It runs only for that same-repository, non-draft pull request, never includes repository secrets in the prompt, and never approves. When it requests changes the job fails and the required `AI review` check blocks the merge until a newer commit is reviewed; setting the `AI_REVIEW_ENFORCE` repository variable to `0` keeps it advisory.
- Parse imported device files locally and carry only connection settings. SecureCRT settings exports contain encrypted passwords (`Password`, `Password V2`) and a configuration passphrase; importers must ignore those fields and never copy them into the device library, logs, or error messages.
- Limit file writes to destinations the operator selected or to application-managed storage. Session logs stay in the app log directory and use owner-only permissions where the platform supports it. Keep app-configured forwards bound to loopback. OpenSSH configuration can supply additional forwarding rules.
- Dragging a selection must move only the selected saved profiles and the contents of selected folders. Reject moves into a selected folder’s descendants or into a conflicting folder path. Validate the full move before writing profile changes.
- Folder deletion requires confirmation and is limited to the selected folder and its descendants. Check the confirmed set of saved-device IDs against current storage before deleting any profiles.
- Treat logon automation and keyword sets as configuration, not secrets. **Expect / send steps, initial commands, and button payloads are stored unencrypted in the device library or browser storage.** Never put a password or key in them; use the credential vault for passwords, and leave expect/send text free of secrets.
- Known-hosts edits are explicit operator actions. Removal rewrites `~/.ssh/known_hosts` through a temporary file and leaves an audit comment; the app never removes entries automatically.
- Telnet and raw TCP are unencrypted transports. Credentials and terminal output on those transports cross the network in clear text; use SSH when the device supports it.
- Printed transcripts are written to the operating-system temporary directory before being opened. They can contain sensitive terminal output and are not deleted automatically.

Report issues that could expose credentials, bypass host verification, execute commands without authorization, redirect input to the wrong session, write outside an intended path, or compromise release artifacts. Include the attacker-controlled input, required user interaction, and affected assets when describing impact.

## Release automation

- Protect `develop`, `pre-release`, and `main` with branch rulesets that require a pull request, require signed commits, and block force pushes and deletion. Require the `Branch flow` status check so only `develop` can target `pre-release` and only `pre-release` can target `main`; the check runs from the base commit so a pull request cannot rewrite it. The release workflows sign every commit they create, so a promotion satisfies `required_signatures` on its own; the admin role bypass that remains on these branches exists only to land the unsigned commits created before the signing key was introduced, and should be removed once none are left in history. Do not extend that bypass to other roles.

- `.github/actions/sign-commits` imports a dedicated OpenPGP key from the `RELEASE_GPG_KEY` repository secret and signs the version and release-note commits, keeping `github-actions[bot]` as the author and the maintainer account as committer and key owner. The key exists only for this automation and is never used by the app; it must not be a copy of the maintainer's personal signing key. Rotate it by generating a new key, registering the public half on the account, replacing the secret, and deleting the old key. GitHub does not sign commits created through the REST API, which is why the workflows sign locally instead.

- Automated dependency updates target `develop` and follow the same branch flow as any other change: never merge a dependency update directly into `pre-release` or `main`. `renovate.json` and `.github/dependabot.yml` must both pin their base branch to `develop`, and a security update that lands on the default branch alone is incomplete until `develop` is promoted through `pre-release` to `main`.

Scope the release automation credential to this repository. Restrict write access to `main` and `develop`, and protect the release workflows, their helper scripts, and the signing action through code review. See [repository setup](.github/SETUP.md) for the release credential and branch requirements.

Installer build jobs use read-only repository permissions and no release or platform signing secrets. The release jobs attach the resulting artifacts using their scoped GitHub Actions token. Windows installers have no Authenticode signature, and macOS packages have no Developer ID signature or notarization.
