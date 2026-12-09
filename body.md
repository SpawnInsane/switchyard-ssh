# Release notes

- Let saved SSH and SFTP logins verify a new device's host key and connect on the first attempt.
- Reuse connection defaults, save profiles from Quick connect, and find devices by description.
- Bulk-edit descriptions and export selected devices with optional redaction of usernames, key paths, and jump hosts.
- Clone or reorder sessions, reconnect selected sessions, and rename, copy, replace, or reopen a workspace snapshot at startup.
- Right-click in Session Manager to create, rename, move, or delete nested folders. Move folders with a destination picker or Cut and Paste.
- Select saved sessions and folders with Shift-click or Alt-click. Drag selections between folders or reorder siblings in Manual order.
- Right-click saved sessions, folders, tabs, terminal output, and saved commands for actions and editing. Review commands and clipboard input for the selected terminal before sending.
- Add Telnet and raw TCP sessions alongside SSH, SFTP, local shell, and serial, with Telnet terminal-type and window-size negotiation.
- Add per-device logon automation: an initial command, an optional carriage return, and expect/send steps with per-step timeouts.
- Add per-device logging settings: raw or screen-text logs, file-name templates, timestamping, midnight rollover, unique names, and start-on-connect.
- Extend terminal emulation choices to xterm 256-colour, xterm, VT100/102/220/320, ANSI, SCO ANSI, Linux console, and dumb terminals.
- Add a command window with active, visible, and all-session scopes plus history, and a user-defined button bar.
- Add keyword highlighting sets with per-rule colour, bold, and case sensitivity.
- Add a known-hosts viewer that shows key types and SHA-256 fingerprints and can prune entries with an audit comment.
- Add printable transcripts and `--list-sessions`, `--export`, and `--import` command-line switches with name/folder filters.
- Allow jump-host chains and multiple TCP forwards per device.
- Add frontend unit tests with Vitest and extend the README and security policy for the new features.
- Add issue templates for bug reports and feature requests.
