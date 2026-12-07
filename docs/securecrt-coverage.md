# SecureCRT feature coverage

Switchyard uses the [SecureCRT feature list](https://www.vandyke.com/products/securecrt/features.html) as a functional reference for its own desktop interface.

| Area | Switchyard support | Remaining work |
| --- | --- | --- |
| Workspace | Tabs, row and column tiling, named snapshots, session filtering, status, batch disconnect and close | Moving tabs between windows, cascading, independent tab groups, dockable panels, batch session locking |
| Device library | Profiles and nested folders with folder-scoped search, persistent folder expansion and sorting, folder creation and rename, whole-folder connections, selected profile connections, bulk folder and login edits, opt-in reopening of saved device tabs, one-time connections, JSON backup, CSV and TSV import | Separate startup session presets, drag-and-drop organization, a separate inline connection bar |
| SSH connections | SSH2, IPv4 and IPv6, password and keyboard-interactive prompts, identities, certificates, known-host verification, jump hosts, compression, keepalive, agent and X11 forwarding | SSH1; in-app credential vault, password caching, key generation and upload, host-key UI; support for PPK, X.509 and smart cards beyond the installed client |
| Crypto and authentication | Algorithms, agent identities and GSSAPI depend on the installed OpenSSH build and host configuration | Equivalent coverage for every vendor-listed algorithm and an FIPS-validated distribution |
| Tunnels and proxies | Local SOCKS listener and a local or remote fixed forward. Extra forwards, proxy commands and custom proxy chains can be configured through OpenSSH | Named reusable proxy profiles, multiple fixed forwards in the editor, and graphical setup for third-party proxies |
| Terminal display | xterm compatibility, ANSI and true color, UTF-8, mouse reporting, resize propagation, per-device font, scrollback, theme and cursor, fixed or fitted terminal dimensions, selectable SSH TERM, text search with highlighting | Dedicated legacy emulations, specialized alternate keyboard modes, NRCS parity, remote-triggered 80/132-column switching, right-to-left parity, raw network mode, width-based font scaling, persistent highlighting rules |
| Input and accessibility | Standard selection and clipboard, multiline paste review, and an input composer for the active terminal | Graphical keymaps, shortcuts tied to profiles, programmable toolbars, ANSI clipboard formatting, automatic copy, special mouse paste, full accessibility audit |
| Command workflow | Searchable command library with JSON backup, reviewed input to the selected terminal, opt-in per-tab composer history, local shells, persistent scratchpad and text export | Custom button bars, login workflows, script editor and recorder, vendor scripting APIs and multi-session execution |
| Remote file transfer | Independent interactive SFTP tabs for saved or one-time sessions | Reusing an SSH connection for SFTP, drag-and-drop uploads, ASCII and binary transfer actions, Kermit and the modem protocols, built-in TFTP service |
| Serial and additional protocols | Serial console with discovered or manually entered ports, configurable line settings, live byte and ASCII inspector | Telnet and TLS variants, RDP, modem dialing, Windows named pipes, synchronized hex and text selection |
| Logging and printing | On-demand raw output logs and plaintext exports from selection or scrollback | Auto-start, filename templates, rotation, log hooks, launch flags, and local and host-controlled print workflows |
| Desktop distribution | Tauri targets Windows, macOS, and Linux, with native package tooling | Verified installers across all three systems, update delivery, enterprise installer policy, connection launch URLs, and standalone utilities |

The vendor's licensing, evaluation terms, support contracts and integration with its other products are part of its commercial offering. Switchyard makes no claim of certification or feature parity.
