use crate::{
    askpass::{Askpass, HostKeyConfirmation},
    logging::{LogSettings, LogWriter},
    telnet::TelnetCodec,
    vault::Vault,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use portable_pty::{Child, ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use serial2::{CharSize, FlowControl, Parity, SerialPort, Settings, StopBits};
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{Ipv6Addr, Shutdown, SocketAddr, TcpStream, ToSocketAddrs},
    path::Path,
    sync::{
        Arc, Mutex, mpsc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, ipc::Channel};
use uuid::Uuid;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct Endpoint {
    pub(crate) host: String,
    pub(crate) username: String,
    pub(crate) port: Option<u16>,
    #[serde(default)]
    options: SshOptions,
    #[serde(default)]
    terminal: TerminalPreferences,
    #[serde(default)]
    logon: LogonActions,
    #[serde(default)]
    logging: LogSettings,
    #[serde(
        default,
        rename = "credentialId",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) credential_id: Option<Uuid>,
}

/// Logon automation: an optional first command plus expect/send steps.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct LogonActions {
    pub initial_command: String,
    pub send_initial_carriage_return: bool,
    pub expect_send: Vec<ExpectSend>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ExpectSend {
    pub expect: String,
    pub send: String,
    pub timeout_ms: Option<u32>,
}

const MAX_LOGON_STEPS: usize = 32;

impl LogonActions {
    fn validate(&self) -> Result<(), String> {
        if self.initial_command.chars().count() > 4000
            || self
                .initial_command
                .chars()
                .any(|ch| ch.is_control() && !matches!(ch, '\r' | '\n' | '\t'))
        {
            return Err(
                "Use a logon command of up to 4,000 characters without control characters.".into(),
            );
        }
        if self.expect_send.len() > MAX_LOGON_STEPS {
            return Err(format!("Use at most {MAX_LOGON_STEPS} logon steps."));
        }
        for step in &self.expect_send {
            if step.expect.trim().is_empty() || step.expect.chars().count() > 200 {
                return Err("Every logon step needs an expect string of up to 200 characters.".into());
            }
            if step.send.chars().count() > 4000
                || step
                    .send
                    .chars()
                    .any(|ch| ch.is_control() && !matches!(ch, '\r' | '\n' | '\t'))
            {
                return Err("Logon responses may contain up to 4,000 characters.".into());
            }
            if step
                .timeout_ms
                .is_some_and(|timeout| !(100..=60_000).contains(&timeout))
            {
                return Err("Logon step timeouts must be between 0.1 and 60 seconds.".into());
            }
        }
        Ok(())
    }
}

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
struct TerminalPreferences {
    theme: Option<TerminalTheme>,
    font_size: Option<u8>,
    scrollback: Option<u32>,
    columns: Option<u16>,
    rows: Option<u16>,
    cursor: Option<CursorShape>,
    term: Option<TerminalType>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum TerminalTheme {
    Dark,
    Light,
    Solarized,
    System,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum CursorShape {
    Bar,
    Block,
    Underline,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum TerminalType {
    #[serde(rename = "xterm-256color")]
    Xterm256,
    Xterm,
    #[serde(rename = "vt100")]
    Vt100,
    #[serde(rename = "vt102")]
    Vt102,
    #[serde(rename = "vt220")]
    Vt220,
    #[serde(rename = "vt320")]
    Vt320,
    Ansi,
    #[serde(rename = "scoansi")]
    ScoAnsi,
    Linux,
    Dumb,
}

impl TerminalType {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Xterm256 => "xterm-256color",
            Self::Xterm => "xterm",
            Self::Vt100 => "vt100",
            Self::Vt102 => "vt102",
            Self::Vt220 => "vt220",
            Self::Vt320 => "vt320",
            Self::Ansi => "ansi",
            Self::ScoAnsi => "scoansi",
            Self::Linux => "linux",
            Self::Dumb => "dumb",
        }
    }
}

impl TerminalPreferences {
    fn validate(&self) -> Result<(), String> {
        if self
            .font_size
            .is_some_and(|size| !(10..=32).contains(&size))
            || self
                .scrollback
                .is_some_and(|lines| !(100..=128000).contains(&lines))
        {
            return Err("Use a font size of 10–32 and a scrollback of 100–128,000 lines.".into());
        }
        terminal_size(self.columns.unwrap_or(80), self.rows.unwrap_or(24))?;
        Ok(())
    }
}

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
struct SshOptions {
    identity_file: String,
    certificate_file: String,
    jump_host: String,
    keep_alive: Option<u16>,
    compression: bool,
    forward_agent: bool,
    forward_x11: bool,
    socks_port: Option<u16>,
    /// Legacy single forward, still written by older devices.
    tcp_forward: Option<TcpForward>,
    /// Additional local/remote forwards, applied in order.
    forwards: Vec<TcpForward>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct TcpForward {
    direction: ForwardDirection,
    listen_port: u16,
    target_host: String,
    target_port: u16,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum ForwardDirection {
    Local,
    Remote,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SessionKind {
    #[default]
    Ssh,
    Sftp,
    Local,
    /// Telnet over TCP with RFC 854 option negotiation.
    Telnet,
    /// Raw TCP byte pipe.
    Raw,
}

impl SessionKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Ssh => "SSH",
            Self::Sftp => "SFTP",
            Self::Local => "Local shell",
            Self::Telnet => "Telnet",
            Self::Raw => "Raw TCP",
        }
    }
}

impl Endpoint {
    pub fn validated(mut self) -> Result<Self, String> {
        self.host = normalize_host(&self.host);
        if !is_valid_host(&self.host) {
            return Err("Enter a hostname, SSH config alias, or IPv4/IPv6 address.".into());
        }

        self.username = self.username.trim().to_owned();
        if !valid_username(&self.username) {
            return Err("Enter a valid SSH username.".into());
        }
        if self.port == Some(0) {
            return Err("The SSH port must be between 1 and 65535.".into());
        }
        self.options.validate()?;
        self.terminal.validate()?;
        self.logon.validate()?;
        self.logging.validate()?;
        Ok(self)
    }

    fn command(&self, kind: SessionKind) -> CommandBuilder {
        self.command_with_vault(kind, false, false)
    }

    fn command_with_vault(
        &self,
        kind: SessionKind,
        using_vault: bool,
        legacy_host_keys: bool,
    ) -> CommandBuilder {
        let (program, port_flag) = match kind {
            SessionKind::Ssh => (executable("ssh"), "-p"),
            SessionKind::Sftp => (executable("sftp"), "-P"),
            SessionKind::Local | SessionKind::Telnet | SessionKind::Raw => {
                unreachable!("this session kind does not use OpenSSH")
            }
        };
        let mut command = CommandBuilder::new(program);
        if matches!(kind, SessionKind::Ssh) {
            command.arg("-tt");
        }
        if using_vault {
            command.args([
                "-o",
                "StrictHostKeyChecking=ask",
                "-o",
                "PasswordAuthentication=yes",
                "-o",
                "KbdInteractiveAuthentication=no",
                "-o",
                "PubkeyAuthentication=no",
                "-o",
                "PreferredAuthentications=password",
                "-o",
                "NumberOfPasswordPrompts=1",
                "-o",
                "BatchMode=no",
                "-o",
                "ControlMaster=no",
                "-o",
                "ControlPath=none",
                "-o",
                "PermitLocalCommand=no",
                "-o",
                "ProxyCommand=none",
                "-o",
                "ProxyJump=none",
            ]);
        } else {
            command.args(["-o", "StrictHostKeyChecking=ask"]);
        }
        if legacy_host_keys {
            command.args(["-o", "HostKeyAlgorithms=+ssh-rsa"]);
        }
        command.args(["-o", "ConnectTimeout=15"]);
        self.options.apply(&mut command, kind);
        if let Some(port) = self.port {
            command.args([port_flag, &port.to_string()]);
        }
        if !self.username.is_empty() {
            command.args(["-o", &format!("User={}", self.username)]);
        }
        let destination = match kind {
            SessionKind::Sftp if self.host.contains(':') => format!("[{}]", self.host),
            _ => self.host.clone(),
        };
        command.args(["--", &destination]);
        if matches!(kind, SessionKind::Ssh) {
            command.env(
                "TERM",
                self.terminal
                    .term
                    .as_ref()
                    .map_or("xterm-256color", TerminalType::as_str),
            );
        } else {
            command.env("TERM", "xterm-256color");
        }
        command.env("SSH_ASKPASS_REQUIRE", "never");
        command
    }
}

pub(crate) fn valid_username(username: &str) -> bool {
    username.len() <= 128
        && !username.starts_with('-')
        && username
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.@-".contains(&byte))
}

/// OpenSSH silently falls back to the local account name when no user is given,
/// so an SSH/SFTP connection with a blank username must ask instead of connecting.
fn needs_ssh_username(kind: SessionKind, username: &str) -> bool {
    matches!(kind, SessionKind::Ssh | SessionKind::Sftp) && username.trim().is_empty()
}

fn normalize_host(host: &str) -> String {
    let host = host.trim();
    host.strip_prefix('[')
        .and_then(|part| part.strip_suffix(']'))
        .filter(|part| is_ipv6_destination(part))
        .unwrap_or(host)
        .to_owned()
}

fn is_valid_host(host: &str) -> bool {
    let dns = host
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte));
    host.len() <= 253 && (dns || is_ipv6_destination(host))
}

/// One hop of a `-J` chain: an OpenSSH alias or hostname, optionally `user@`.
fn valid_hop(hop: &str) -> bool {
    let hop = hop.trim();
    if hop.len() > 253 {
        return false;
    }
    let (user, host) = match hop.split_once('@') {
        Some((user, host)) => (Some(user), host),
        None => (None, hop),
    };
    user.is_none_or(valid_username) && is_valid_host(host)
}

fn is_ipv6_destination(host: &str) -> bool {
    let (address, scope) = host
        .split_once('%')
        .map_or((host, None), |(address, scope)| (address, Some(scope)));
    address.parse::<Ipv6Addr>().is_ok()
        && scope.is_none_or(|zone| {
            !zone.is_empty()
                && zone
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
        })
}

impl SshOptions {
    fn validate(&mut self) -> Result<(), String> {
        for path in [&mut self.identity_file, &mut self.certificate_file] {
            *path = path.trim().into();
            if path.len() > 4096 || path.chars().any(|ch| ch.is_control() || ch == '"') {
                return Err("Enter a valid identity or certificate file path.".into());
            }
        }
        self.jump_host = self.jump_host.trim().into();
        // Accept a comma-separated chain of trusted OpenSSH aliases; full proxy
        // syntax belongs in ssh_config.
        if !self.jump_host.is_empty()
            && (self.jump_host.len() > 1024
                || self.jump_host.split(',').any(|hop| !valid_hop(hop)))
        {
            return Err("Enter a hostname or OpenSSH alias for each jump host.".into());
        }
        if self
            .keep_alive
            .is_some_and(|seconds| !(1..=3600).contains(&seconds))
            || self.socks_port == Some(0)
        {
            return Err("Use a keepalive of 1–3600 seconds and a SOCKS port of 1–65535.".into());
        }
        if self.forwards.len() > 16 {
            return Err("Use at most 16 port forwards per device.".into());
        }
        let mut forwards = self.forwards.iter_mut().collect::<Vec<_>>();
        if let Some(forward) = &mut self.tcp_forward {
            forwards.push(forward);
        }
        for forward in forwards {
            forward.target_host = normalize_host(&forward.target_host);
            if !is_valid_host(&forward.target_host)
                || forward.listen_port == 0
                || forward.target_port == 0
            {
                return Err("Enter a destination host and valid ports for TCP forwarding.".into());
            }
        }
        Ok(())
    }

    fn apply(&self, command: &mut CommandBuilder, kind: SessionKind) {
        if !self.identity_file.is_empty() {
            command.args(["-i", &self.identity_file]);
        }
        if !self.certificate_file.is_empty() {
            command.args([
                "-o",
                &format!("CertificateFile=\"{}\"", self.certificate_file),
            ]);
        }
        if !self.jump_host.is_empty() {
            command.args(["-J", &self.jump_host]);
        }
        if let Some(seconds) = self.keep_alive {
            command.args([
                "-o",
                &format!("ServerAliveInterval={seconds}"),
                "-o",
                "ServerAliveCountMax=3",
            ]);
        }
        if self.compression {
            command.arg("-C");
        }
        if self.forward_agent {
            command.arg("-A");
        }
        if matches!(kind, SessionKind::Ssh) {
            if self.forward_x11 {
                command.arg("-X");
            }
            if let Some(port) = self.socks_port {
                command.args(["-D", &format!("127.0.0.1:{port}")]);
            }
            for forward in self.tcp_forward.iter().chain(self.forwards.iter()) {
                let flag = match forward.direction {
                    ForwardDirection::Local => "-L",
                    ForwardDirection::Remote => "-R",
                };
                let target = if forward.target_host.contains(':') {
                    format!("[{}]", forward.target_host)
                } else {
                    forward.target_host.clone()
                };
                command.args([
                    flag,
                    &format!(
                        "127.0.0.1:{}:{target}:{}",
                        forward.listen_port, forward.target_port
                    ),
                ]);
            }
            if self.socks_port.is_some()
                || self.tcp_forward.is_some()
                || !self.forwards.is_empty()
            {
                command.args(["-o", "ExitOnForwardFailure=yes"]);
            }
        }
    }
}

fn executable(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.into()
    }
}

fn local_shell() -> CommandBuilder {
    let program = if cfg!(windows) {
        std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into())
    } else {
        std::env::var("SHELL")
            .ok()
            .filter(|path| Path::new(path).is_absolute())
            .unwrap_or_else(|| "/bin/sh".into())
    };
    let mut command = CommandBuilder::new(program);
    command.env("TERM", "xterm-256color");
    command
}

type SessionLog = Arc<Mutex<Option<LogWriter>>>;

struct Session {
    master: Option<Box<dyn MasterPty + Send>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    stop: SessionStop,
    log: SessionLog,
    host: String,
    telnet: Option<Arc<Mutex<TelnetCodec>>>,
    _askpass: Option<Askpass>,
}

enum SessionStop {
    Process(Box<dyn ChildKiller + Send + Sync>),
    Serial(Arc<AtomicBool>),
    Network(TcpStream),
}

impl SessionStop {
    fn stop(&mut self) -> std::io::Result<()> {
        match self {
            Self::Process(killer) => killer.kill(),
            Self::Serial(cancelled) => {
                cancelled.store(true, Ordering::Relaxed);
                Ok(())
            }
            Self::Network(stream) => stream.shutdown(Shutdown::Both),
        }
    }
}

#[derive(Clone, Default)]
pub struct Sessions(Arc<Mutex<HashMap<Uuid, Session>>>);

impl Sessions {
    fn close(&self, id: Uuid) -> Result<(), String> {
        if let Some(session) = self.0.lock().map_err(|err| err.to_string())?.get_mut(&id) {
            session
                .stop
                .stop()
                .map_err(|err| format!("Could not stop the session: {err}"))?;
            if let Ok(mut log) = session.log.lock()
                && let Some(writer) = log.as_mut()
            {
                let _ = writer.flush();
            }
        }
        Ok(())
    }

    pub fn close_all(&self) {
        if let Ok(mut sessions) = self.0.lock() {
            for session in sessions.values_mut() {
                let _ = session.stop.stop();
                if let Ok(mut log) = session.log.lock()
                    && let Some(writer) = log.as_mut()
                {
                    let _ = writer.flush();
                }
            }
        }
    }

    fn remove(&self, id: Uuid) {
        let session = self
            .0
            .lock()
            .ok()
            .and_then(|mut sessions| sessions.remove(&id));
        drop(session);
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionEvent {
    Output { data: String },
    Exit { status: String },
    LogError { message: String },
}

fn terminal_size(cols: u16, rows: u16) -> Result<PtySize, String> {
    if !(2..=1000).contains(&cols) || !(1..=500).contains(&rows) {
        return Err("Terminal size is out of range.".into());
    }
    Ok(PtySize {
        cols,
        rows,
        pixel_width: 0,
        pixel_height: 0,
    })
}

#[tauri::command]
pub fn validate_endpoint(endpoint: Endpoint) -> Result<Endpoint, String> {
    endpoint.validated()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_session(
    app: tauri::AppHandle,
    endpoint: Option<Endpoint>,
    kind: SessionKind,
    use_vault: bool,
    profile_id: Option<Uuid>,
    cols: u16,
    rows: u16,
    output: Channel<SessionEvent>,
) -> Result<Uuid, String> {
    let size = terminal_size(cols, rows)?;
    tauri::async_runtime::spawn_blocking(move || {
        match kind {
            SessionKind::Local => start_process(
                &app.state::<Sessions>(),
                |_legacy| Ok((local_shell(), None::<Askpass>)),
                "local shell".to_owned(),
                size,
                output,
            ),
            SessionKind::Telnet | SessionKind::Raw => {
                Err("Telnet and Raw sessions use the TCP transport.".into())
            }
            _ => {
                let mut endpoint = if use_vault {
                    let profile =
                        profile_id.ok_or("Select a saved device to use the credential vault.")?;
                    app.state::<crate::profiles::Profiles>()
                        .saved_endpoint(profile)?
                } else {
                    endpoint.ok_or("Enter a remote destination.")?
                }
                .validated()?;
                let host = endpoint.host.clone();
                if use_vault {
                    let id = endpoint
                        .credential_id
                        .ok_or("This device no longer has a saved login.")?;
                    if !endpoint.options.jump_host.is_empty() {
                        return Err("Use a manual connection for a device with a jump host.".into());
                    }
                    let (username, password) = app.state::<Vault>().resolve(id)?;
                    if !username.is_empty() {
                        endpoint.username = username;
                    }
                    if endpoint.username.is_empty() {
                        return Err(
                            "Enter an SSH username in the device or the saved login.".into()
                        );
                    }
                    let dialog_app = app.clone();
                    let dialog_host = endpoint.host.clone();
                    let confirm: HostKeyConfirmation =
                        Arc::new(move |prompt, timeout| {
                            use tauri_plugin_dialog::{
                                DialogExt, MessageDialogButtons, MessageDialogKind,
                            };

                            let (respond, response) = std::sync::mpsc::channel();
                            dialog_app
                                .dialog()
                                .message(format!("Verify the fingerprint against a trusted source before accepting.\n\n{}", prompt.trim_end()))
                                .title(format!("Verify SSH host key for {dialog_host}"))
                                .kind(MessageDialogKind::Warning)
                                .buttons(MessageDialogButtons::OkCancelCustom(
                                    "Trust host key".into(),
                                    "Cancel".into(),
                                ))
                                .show(move |accepted| {
                                    let _ = respond.send(accepted);
                                });
                            response.recv_timeout(timeout).unwrap_or(false)
                        });
                    let build = move |legacy: bool| {
                        let mut command = endpoint.command_with_vault(kind, true, legacy);
                        let broker = crate::askpass::attach(
                            &mut command,
                            &endpoint.username,
                            &endpoint.host,
                            password.clone(),
                            Arc::clone(&confirm),
                        )?;
                        Ok((command, Some(broker)))
                    };
                    start_process(&app.state::<Sessions>(), build, host, size, output)
                } else {
                    if needs_ssh_username(kind, &endpoint.username) {
                        return Err("Enter an SSH username.".into());
                    }
                    let build = move |legacy: bool| {
                        Ok((
                            endpoint.command_with_vault(kind, false, legacy),
                            None::<Askpass>,
                        ))
                    };
                    start_process(&app.state::<Sessions>(), build, host, size, output)
                }
            }
        }
    })
    .await
    .map_err(|_| "Could not start the terminal session.")?
}

/// One chunk of output from a PTY reader thread.
enum Chunk {
    Data(Vec<u8>),
    End,
}

/// A spawned OpenSSH process and the plumbing that streams its output.
struct Spawned {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    output: mpsc::Receiver<Chunk>,
    askpass: Option<Askpass>,
}

/// Outcome of watching the first bytes of a connection attempt.
enum Trial {
    /// The server offered only legacy host keys; retry once offering ssh-rsa.
    Legacy,
    /// Not the legacy-only failure; keep this attempt and stream its output.
    Proceed(Vec<u8>),
}

/// The message OpenSSH prints when it rejects every host key the server offers
/// because they are all legacy (ssh-rsa/SHA-1 or ssh-dss, which current OpenSSH
/// builds can no longer use even when told to).
const LEGACY_HOST_KEY_MARKER: &str = "no matching host key type found";
const LEGACY_PROBE_LIMIT: usize = 16 * 1024;
const LEGACY_PROBE_DEADLINE: Duration = Duration::from_secs(2);
const LEGACY_PROBE_IDLE: Duration = Duration::from_millis(400);

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|window| window == needle)
}

fn spawn_pty(
    command: CommandBuilder,
    size: PtySize,
    askpass: Option<Askpass>,
) -> Result<Spawned, String> {
    let program = command.get_argv()[0].to_string_lossy().into_owned();
    let pair = native_pty_system()
        .openpty(size)
        .map_err(|err| format!("Could not open a terminal: {err}"))?;
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|err| err.to_string())?;
    let writer = pair.master.take_writer().map_err(|err| err.to_string())?;
    let child = pair.slave.spawn_command(command).map_err(|err| {
        format!("Could not start {program}. Check that it is installed and available. ({err})")
    })?;
    drop(pair.slave);

    let (sender, output) = mpsc::channel();
    thread::Builder::new()
        .name("ssh-output".into())
        .spawn(move || {
            let mut buffer = [0; 16 * 1024];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => {
                        let _ = sender.send(Chunk::End);
                        break;
                    }
                    Ok(len) => {
                        if sender.send(Chunk::Data(buffer[..len].to_vec())).is_err() {
                            break;
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => {
                        let _ = sender.send(Chunk::End);
                        break;
                    }
                }
            }
        })
        .map_err(|err| format!("Could not start reading the terminal: {err}"))?;

    Ok(Spawned {
        master: pair.master,
        writer,
        child,
        output,
        askpass,
    })
}

/// Read just enough of the connection to tell whether it died because the
/// server only offers legacy host keys. Any other output — a banner, a prompt,
/// a different error, or plain silence while authentication runs — keeps the
/// modern-only attempt.
fn classify_host_key_trial(output: &mpsc::Receiver<Chunk>) -> Trial {
    let deadline = Instant::now() + LEGACY_PROBE_DEADLINE;
    let mut prefix = Vec::new();
    loop {
        let now = Instant::now();
        if now >= deadline {
            return Trial::Proceed(prefix);
        }
        let remaining = deadline - now;
        let wait = if prefix.is_empty() {
            remaining
        } else {
            LEGACY_PROBE_IDLE.min(remaining)
        };
        match output.recv_timeout(wait) {
            Ok(Chunk::Data(bytes)) => {
                prefix.extend_from_slice(&bytes);
                if contains_bytes(&prefix, LEGACY_HOST_KEY_MARKER.as_bytes()) {
                    return Trial::Legacy;
                }
                if prefix.len() > LEGACY_PROBE_LIMIT || prefix.contains(&b'\n') {
                    return Trial::Proceed(prefix);
                }
            }
            Ok(Chunk::End) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                return decide_trial(&prefix);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => return Trial::Proceed(prefix),
        }
    }
}

fn decide_trial(prefix: &[u8]) -> Trial {
    if contains_bytes(prefix, LEGACY_HOST_KEY_MARKER.as_bytes()) {
        Trial::Legacy
    } else {
        Trial::Proceed(prefix.to_vec())
    }
}

fn start_process(
    state: &Sessions,
    build: impl Fn(bool) -> Result<(CommandBuilder, Option<Askpass>), String>,
    host: String,
    size: PtySize,
    output: Channel<SessionEvent>,
) -> Result<Uuid, String> {
    {
        let sessions = state.0.lock().map_err(|err| err.to_string())?;
        if sessions.len() >= 16 {
            return Err("Close an open session before starting another.".into());
        }
    }

    let (command, askpass) = build(false)?;
    let mut spawned = spawn_pty(command, size, askpass)?;

    // Try the modern host-key algorithms first. Only when the server offers
    // nothing but legacy host keys do we drop to a single legacy retry, so a
    // modern server never sees the weak ssh-rsa algorithm advertised.
    let buffered = match classify_host_key_trial(&spawned.output) {
        Trial::Proceed(prefix) => prefix,
        Trial::Legacy => {
            let _ = spawned.child.kill();
            let _ = spawned.child.wait();
            drop(spawned);
            let (command, askpass) = build(true)?;
            spawned = spawn_pty(command, size, askpass)?;
            Vec::new()
        }
    };

    {
        let sessions = state.0.lock().map_err(|err| err.to_string())?;
        if sessions.len() >= 16 {
            let _ = spawned.child.kill();
            return Err("Close an open session before starting another.".into());
        }
    }

    let Spawned {
        master,
        writer,
        child,
        output: chunks,
        askpass,
    } = spawned;
    let id = Uuid::new_v4();
    let log = SessionLog::default();
    let killer = child.clone_killer();
    let writer = Arc::new(Mutex::new(writer));
    {
        let mut sessions = state.0.lock().map_err(|err| err.to_string())?;
        sessions.insert(
            id,
            Session {
                master: Some(master),
                writer: writer.clone(),
                stop: SessionStop::Process(killer),
                log: log.clone(),
                host,
                telnet: None,
                _askpass: askpass,
            },
        );
    }

    let pump_state = state.clone();
    let pump_log = log.clone();
    let sink = output.clone();
    let pump = thread::Builder::new().name("ssh-output".into()).spawn(move || {
        if !buffered.is_empty() && !send_output(&sink, &pump_log, &buffered) {
            let _ = pump_state.close(id);
            return;
        }
        while let Ok(Chunk::Data(bytes)) = chunks.recv() {
            if !send_output(&sink, &pump_log, &bytes) {
                let _ = pump_state.close(id);
                break;
            }
        }
    });
    let pump = match pump {
        Ok(pump) => pump,
        Err(err) => {
            let _ = state.close(id);
            state.remove(id);
            return Err(format!("Could not start reading the terminal: {err}"));
        }
    };

    let waiter_state = state.clone();
    let waiter = thread::Builder::new().name("ssh-exit".into()).spawn(move || {
        let mut child = child;
        let status = match child.wait() {
            Ok(exit) => exit.to_string(),
            Err(err) => format!("Could not read SSH exit status: {err}"),
        };
        // ConPTY can keep its output pipe open until the master closes.
        waiter_state.remove(id);
        let _ = pump.join();
        let _ = output.send(SessionEvent::Exit { status });
    });
    if let Err(err) = waiter {
        let _ = state.close(id);
        state.remove(id);
        return Err(format!("Could not monitor the SSH process: {err}"));
    }
    Ok(id)
}

fn send_output(channel: &Channel<SessionEvent>, log: &SessionLog, bytes: &[u8]) -> bool {
    if let Err(message) = log_output(log, bytes) {
        let _ = channel.send(SessionEvent::LogError { message });
    }
    channel
        .send(SessionEvent::Output {
            data: STANDARD.encode(bytes),
        })
        .is_ok()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialOptions {
    port: String,
    baud: u32,
    data_bits: u8,
    stop_bits: u8,
    parity: String,
    flow: String,
}

impl SerialOptions {
    fn open(&self) -> Result<SerialPort, String> {
        let port = self.port.trim();
        if !valid_serial_port(port) || !(50..=4_000_000).contains(&self.baud) {
            return Err("Enter a serial device and a supported baud rate.".into());
        }
        let data = match self.data_bits {
            5 => CharSize::Bits5,
            6 => CharSize::Bits6,
            7 => CharSize::Bits7,
            8 => CharSize::Bits8,
            _ => return Err("Data bits must be between 5 and 8.".into()),
        };
        let stop = match self.stop_bits {
            1 => StopBits::One,
            2 => StopBits::Two,
            _ => return Err("Select one or two stop bits.".into()),
        };
        let parity = match &*self.parity {
            "none" => Parity::None,
            "odd" => Parity::Odd,
            "even" => Parity::Even,
            _ => return Err("Select a serial parity setting.".into()),
        };
        let flow = match &*self.flow {
            "none" => FlowControl::None,
            "software" => FlowControl::XonXoff,
            "hardware" => FlowControl::RtsCts,
            _ => return Err("Select a flow control setting.".into()),
        };
        let mut connection = SerialPort::open(port, |mut options: Settings| {
            options.set_raw();
            options.set_baud_rate(self.baud)?;
            options.set_char_size(data);
            options.set_stop_bits(stop);
            options.set_parity(parity);
            options.set_flow_control(flow);
            Ok(options)
        })
        .map_err(|err| format!("Could not open {port}: {err}"))?;
        connection
            .set_read_timeout(Duration::from_millis(100))
            .map_err(|err| err.to_string())?;
        connection
            .set_write_timeout(Duration::from_secs(2))
            .map_err(|err| err.to_string())?;
        Ok(connection)
    }
}

fn valid_serial_port(port: &str) -> bool {
    if cfg!(windows) {
        let name = port
            .strip_prefix(r"\\.\")
            .unwrap_or(port)
            .to_ascii_uppercase();
        return name.strip_prefix("COM").is_some_and(|number| {
            number.parse::<u16>().is_ok_and(|value| value > 0)
                && number.bytes().all(|byte| byte.is_ascii_digit())
        });
    }
    [
        "/dev/tty",
        "/dev/cu.",
        "/dev/rfcomm",
        "/dev/pts/",
        "/dev/serial/by-id/",
        "/dev/serial/by-path/",
    ]
    .iter()
    .any(|prefix| {
        port.strip_prefix(prefix).is_some_and(|name| {
            !name.is_empty()
                && name.len() <= 240
                && name != "."
                && name != ".."
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_.:+-".contains(&byte))
        })
    })
}

#[tauri::command]
pub fn list_serial_ports() -> Result<Vec<String>, String> {
    SerialPort::available_ports()
        .map(|ports| {
            ports
                .into_iter()
                .map(|port| port.to_string_lossy().into_owned())
                .filter(|port| valid_serial_port(port))
                .collect()
        })
        .map_err(|err| format!("Could not list serial devices: {err}"))
}

#[tauri::command]
pub fn start_serial_session(
    state: tauri::State<'_, Sessions>,
    options: SerialOptions,
    output: Channel<SessionEvent>,
) -> Result<Uuid, String> {
    let mut sessions = state.0.lock().map_err(|err| err.to_string())?;
    if sessions.len() >= 16 {
        return Err("Close an open session before starting another.".into());
    }
    let port = options.open()?;
    let host = format!("serial {}", options.port.trim());
    let writer = port.try_clone().map_err(|err| err.to_string())?;
    let cancelled = Arc::new(AtomicBool::new(false));
    let log = SessionLog::default();
    let id = Uuid::new_v4();
    sessions.insert(
        id,
        Session {
            master: None,
            writer: Arc::new(Mutex::new(Box::new(writer))),
            stop: SessionStop::Serial(cancelled.clone()),
            log: log.clone(),
            host,
            telnet: None,
            _askpass: None,
        },
    );
    drop(sessions);

    let reader_state = state.inner().clone();
    let worker = thread::Builder::new()
        .name("serial-output".into())
        .spawn(move || {
            let mut buffer = [0; 4096];
            let mut status = "Serial connection closed".to_owned();
            while !cancelled.load(Ordering::Relaxed) {
                match port.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(len) => {
                        if !send_output(&output, &log, &buffer[..len]) {
                            break;
                        }
                    }
                    Err(err)
                        if matches!(
                            err.kind(),
                            std::io::ErrorKind::TimedOut
                                | std::io::ErrorKind::Interrupted
                                | std::io::ErrorKind::WouldBlock
                        ) => {}
                    Err(err) => {
                        status = format!("Serial connection ended: {err}");
                        break;
                    }
                }
            }
            drop(port);
            reader_state.remove(id);
            let _ = output.send(SessionEvent::Exit { status });
        });
    if let Err(err) = worker {
        state.remove(id);
        return Err(format!("Could not start the serial reader: {err}"));
    }
    Ok(id)
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkOptions {
    endpoint: Endpoint,
    kind: SessionKind,
}

fn resolve_address(host: &str, port: u16) -> Result<SocketAddr, String> {
    let target = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    target
        .to_socket_addrs()
        .map_err(|err| format!("Could not resolve {host}: {err}"))?
        .next()
        .ok_or_else(|| format!("{host} did not resolve to an address."))
}

/// Open a Telnet or Raw TCP session. These protocols bypass OpenSSH entirely.
#[tauri::command]
pub fn start_network_session(
    state: tauri::State<'_, Sessions>,
    options: NetworkOptions,
    cols: u16,
    rows: u16,
    output: Channel<SessionEvent>,
) -> Result<Uuid, String> {
    terminal_size(cols, rows)?;
    if !matches!(options.kind, SessionKind::Telnet | SessionKind::Raw) {
        return Err("Only Telnet and Raw sessions use the TCP transport.".into());
    }
    let endpoint = options.endpoint.validated()?;
    let port = endpoint.port.unwrap_or(23);
    let term = endpoint
        .terminal
        .term
        .map_or("xterm-256color", |term| term.as_str())
        .to_owned();
    let address = resolve_address(&endpoint.host, port)?;
    let stream = TcpStream::connect_timeout(&address, Duration::from_secs(15))
        .map_err(|err| format!("Could not connect to {}:{port}: {err}", endpoint.host))?;
    let _ = stream.set_nodelay(true);
    let mut reader = stream.try_clone().map_err(|err| err.to_string())?;
    let mut raw_writer = stream.try_clone().map_err(|err| err.to_string())?;

    let codec = matches!(options.kind, SessionKind::Telnet)
        .then(|| Arc::new(Mutex::new(TelnetCodec::new(&term, cols, rows))));
    if let Some(codec) = &codec {
        let opening = codec
            .lock()
            .map_err(|err| err.to_string())?
            .take_responses();
        raw_writer
            .write_all(&opening)
            .map_err(|err| format!("Could not start Telnet negotiation: {err}"))?;
    }

    let mut sessions = state.0.lock().map_err(|err| err.to_string())?;
    if sessions.len() >= 16 {
        return Err("Close an open session before starting another.".into());
    }
    let id = Uuid::new_v4();
    let log = SessionLog::default();
    let writer: Arc<Mutex<Box<dyn Write + Send>>> = Arc::new(Mutex::new(Box::new(raw_writer)));
    sessions.insert(
        id,
        Session {
            master: None,
            writer: writer.clone(),
            stop: SessionStop::Network(stream),
            log: log.clone(),
            host: endpoint.host,
            telnet: codec.clone(),
            _askpass: None,
        },
    );
    drop(sessions);

    let reader_state = state.inner().clone();
    let writer_sink = writer.clone();
    let worker = thread::Builder::new()
        .name("tcp-output".into())
        .spawn(move || {
            let mut buffer = [0; 16 * 1024];
            let mut status = "Connection closed".to_owned();
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(len) => {
                        let payload = match &codec {
                            Some(codec) => {
                                let (payload, replies) = {
                                    let Ok(mut codec) = codec.lock() else {
                                        break;
                                    };
                                    (codec.feed(&buffer[..len]), codec.take_responses())
                                };
                                if !replies.is_empty() {
                                    let Ok(mut sink) = writer_sink.lock() else {
                                        break;
                                    };
                                    if sink.write_all(&replies).is_err() {
                                        break;
                                    }
                                }
                                payload
                            }
                            None => buffer[..len].to_vec(),
                        };
                        if !payload.is_empty() && !send_output(&output, &log, &payload) {
                            break;
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(err) => {
                        status = format!("Connection ended: {err}");
                        break;
                    }
                }
            }
            reader_state.remove(id);
            let _ = output.send(SessionEvent::Exit { status });
        });
    if let Err(err) = worker {
        state.remove(id);
        return Err(format!("Could not start the network reader: {err}"));
    }
    Ok(id)
}

fn log_output(log: &SessionLog, bytes: &[u8]) -> Result<(), String> {
    let mut log = log.lock().map_err(|err| err.to_string())?;
    if let Some(writer) = log.as_mut()
        && let Err(err) = writer.write(bytes)
    {
        *log = None;
        return Err(err);
    }
    Ok(())
}

#[tauri::command]
pub fn set_session_logging(
    app: tauri::AppHandle,
    state: tauri::State<'_, Sessions>,
    id: Uuid,
    enabled: bool,
    settings: Option<LogSettings>,
) -> Result<Option<String>, String> {
    let (log, host) = {
        let sessions = state.0.lock().map_err(|err| err.to_string())?;
        let session = sessions.get(&id).ok_or("This session has ended.")?;
        (session.log.clone(), session.host.clone())
    };
    let mut log = log.lock().map_err(|err| err.to_string())?;
    if !enabled {
        if let Some(writer) = log.as_mut() {
            let _ = writer.flush();
        }
        *log = None;
        return Ok(None);
    }
    if let Some(writer) = log.as_ref() {
        return Ok(Some(writer.path().to_string_lossy().into_owned()));
    }
    let directory = app.path().app_log_dir().map_err(|err| err.to_string())?;
    let writer = LogWriter::open(&directory, id, &host, &settings.unwrap_or_default())?;
    let path = writer.path().to_string_lossy().into_owned();
    *log = Some(writer);
    Ok(Some(path))
}

#[tauri::command]
pub async fn write_session(
    state: tauri::State<'_, Sessions>,
    id: Uuid,
    bytes: Vec<u8>,
) -> Result<(), String> {
    if bytes.len() > 16 * 1024 {
        return Err("Terminal input is too large.".into());
    }
    let writer = state
        .0
        .lock()
        .map_err(|err| err.to_string())?
        .get(&id)
        .ok_or("This SSH session has ended.")?
        .writer
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        writer
            .lock()
            .map_err(|err| err.to_string())?
            .write_all(&bytes)
            .map_err(|err| format!("Could not send terminal input: {err}"))
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn resize_session(
    state: tauri::State<'_, Sessions>,
    id: Uuid,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let size = terminal_size(cols, rows)?;
    let sessions = state.0.lock().map_err(|err| err.to_string())?;
    let Some(session) = sessions.get(&id) else {
        return Ok(());
    };
    if let Some(master) = &session.master {
        master.resize(size).map_err(|err| err.to_string())?;
    }
    if let Some(codec) = &session.telnet {
        let frame = codec
            .lock()
            .map_err(|err| err.to_string())?
            .resize(cols, rows);
        if !frame.is_empty() {
            session
                .writer
                .lock()
                .map_err(|err| err.to_string())?
                .write_all(&frame)
                .map_err(|err| format!("Could not resize the Telnet window: {err}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn close_session(state: tauri::State<'_, Sessions>, id: Uuid) -> Result<(), String> {
    state.close(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_saved_terminal_overrides_and_sets_the_ssh_term() {
        let mut endpoint: Endpoint = serde_json::from_value(serde_json::json!({
            "host": "router", "username": "operator", "port": null
        }))
        .unwrap();
        assert_eq!(
            endpoint.command(SessionKind::Ssh).get_env("TERM").unwrap(),
            "xterm-256color"
        );
        endpoint.terminal = serde_json::from_value(serde_json::json!({
            "theme": "light", "fontSize": 18, "scrollback": 128000, "columns": 132, "rows": 32,
            "cursor": "block", "term": "vt100"
        }))
        .unwrap();
        assert!(endpoint.clone().validated().is_ok());
        assert_eq!(
            endpoint.command(SessionKind::Ssh).get_env("TERM").unwrap(),
            "vt100"
        );
        assert_eq!(
            endpoint.command(SessionKind::Sftp).get_env("TERM").unwrap(),
            "xterm-256color"
        );
        endpoint.terminal.columns = Some(1001);
        assert!(endpoint.validated().is_err());
    }

    #[test]
    fn sftp_uses_its_own_port_flag_and_ipv6_destination_syntax() {
        let endpoint = Endpoint {
            host: "[fe80::1%eth0]".into(),
            username: "operator".into(),
            port: Some(2222),
            terminal: TerminalPreferences::default(),
            logon: LogonActions::default(),
            logging: LogSettings::default(),
            credential_id: None,
            options: SshOptions {
                identity_file: "/keys/my key".into(),
                certificate_file: "/keys/my certificate.pub".into(),
                jump_host: "lab-gateway".into(),
                socks_port: Some(1080),
                forward_x11: true,
                ..SshOptions::default()
            },
        }
        .validated()
        .unwrap();
        let command = endpoint.command(SessionKind::Sftp);
        let argv = command.get_argv();
        assert_eq!(argv[0], executable("sftp").as_str());
        assert!(argv.ends_with(&[
            "-P".into(),
            "2222".into(),
            "-o".into(),
            "User=operator".into(),
            "--".into(),
            "[fe80::1%eth0]".into()
        ]));
        assert!(argv.iter().any(|arg| arg == "/keys/my key"));
        assert!(
            argv.iter()
                .any(|arg| arg == "CertificateFile=\"/keys/my certificate.pub\"")
        );
        assert!(
            !argv
                .iter()
                .any(|arg| arg == "-tt" || arg == "-X" || arg == "-D")
        );
    }

    #[test]
    fn accepts_console_devices_and_rejects_non_device_paths() {
        if cfg!(windows) {
            assert!(valid_serial_port("COM3"));
            assert!(valid_serial_port(r"\\.\COM20"));
            assert!(!valid_serial_port("COM0"));
        } else {
            assert!(valid_serial_port("/dev/ttyUSB0"));
            assert!(valid_serial_port("/dev/serial/by-id/usb-a:b"));
            assert!(!valid_serial_port("/dev/serial/by-id/../ttyUSB0"));
        }
        assert!(!valid_serial_port("general.txt"));
    }

    #[test]
    fn accepts_aliases_and_ipv6_as_literal_destinations() {
        let endpoint = Endpoint {
            host: " [2001:db8::2] ".into(),
            username: " netops ".into(),
            port: Some(2222),
            options: SshOptions::default(),
            terminal: TerminalPreferences::default(),
            logon: LogonActions::default(),
            logging: LogSettings::default(),
            credential_id: None,
        }
        .validated()
        .unwrap();
        assert_eq!(endpoint.host, "2001:db8::2");
        let command = endpoint.command(SessionKind::Ssh);
        let args = command.get_argv();
        assert!(args.ends_with(&[
            "-p".into(),
            "2222".into(),
            "-o".into(),
            "User=netops".into(),
            "--".into(),
            "2001:db8::2".into()
        ]));

        let alias = Endpoint {
            host: "branch-fw".into(),
            username: "".into(),
            options: SshOptions::default(),
            terminal: TerminalPreferences::default(),
            logon: LogonActions::default(),
            logging: LogSettings::default(),
            credential_id: None,
            port: None,
        }
        .validated()
        .unwrap();
        let command = alias.command(SessionKind::Ssh);
        let args = command.get_argv();
        assert!(args.ends_with(&["--".into(), "branch-fw".into()]));
        assert!(
            !args
                .iter()
                .any(|arg| arg == "-p" || arg.to_string_lossy().starts_with("User="))
        );
    }

    #[test]
    fn rejects_invalid_destinations_and_options() {
        for host in [
            "",
            "-F",
            "user@router",
            "host name",
            "ssh://host",
            "host\n-a",
        ] {
            assert!(
                Endpoint {
                    host: host.into(),
                    username: "".into(),
                    options: SshOptions::default(),
                    terminal: TerminalPreferences::default(),
                    logon: LogonActions::default(),
                    logging: LogSettings::default(),
                    credential_id: None,
                    port: None
                }
                .validated()
                .is_err()
            );
        }
        assert!(
            Endpoint {
                host: "router".into(),
                username: "-f".into(),
                options: SshOptions::default(),
                terminal: TerminalPreferences::default(),
                logon: LogonActions::default(),
                logging: LogSettings::default(),
                credential_id: None,
                port: Some(22)
            }
            .validated()
            .is_err()
        );
        assert!(
            Endpoint {
                host: "router".into(),
                username: "".into(),
                options: SshOptions::default(),
                terminal: TerminalPreferences::default(),
                logon: LogonActions::default(),
                logging: LogSettings::default(),
                credential_id: None,
                port: Some(0)
            }
            .validated()
            .is_err()
        );
    }

    #[test]
    fn applies_every_forward_in_order_and_accepts_a_jump_chain() {
        let endpoint = Endpoint {
            host: "router".into(),
            username: String::new(),
            port: None,
            options: SshOptions {
                jump_host: "edge-fw, lab-gateway".into(),
                forwards: vec![
                    TcpForward {
                        direction: ForwardDirection::Local,
                        listen_port: 8080,
                        target_host: "10.0.0.5".into(),
                        target_port: 80,
                    },
                    TcpForward {
                        direction: ForwardDirection::Remote,
                        listen_port: 9000,
                        target_host: "fe80::1".into(),
                        target_port: 443,
                    },
                ],
                ..SshOptions::default()
            },
            terminal: TerminalPreferences::default(),
            logon: LogonActions::default(),
            logging: LogSettings::default(),
            credential_id: None,
        }
        .validated()
        .unwrap();
        let command = endpoint.command(SessionKind::Ssh);
        let argv = command
            .get_argv()
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert!(argv.iter().any(|arg| arg == "-J"));
        let jump = argv.iter().position(|arg| arg == "-J").unwrap();
        assert_eq!(argv[jump + 1], "edge-fw, lab-gateway");
        assert!(argv.contains(&"127.0.0.1:8080:10.0.0.5:80".to_string()));
        assert!(argv.contains(&"127.0.0.1:9000:[fe80::1]:443".to_string()));
        assert_eq!(
            argv.iter().filter(|arg| *arg == "-L").count(),
            1,
            "one local forward expected"
        );
        assert_eq!(argv.iter().filter(|arg| *arg == "-R").count(), 1);
        assert!(argv.contains(&"ExitOnForwardFailure=yes".to_string()));
    }

    #[test]
    fn rejects_malformed_jump_hosts_and_logon_scripts() {
        let mut endpoint = Endpoint {
            host: "router".into(),
            username: String::new(),
            port: None,
            options: SshOptions::default(),
            terminal: TerminalPreferences::default(),
            logon: LogonActions::default(),
            logging: LogSettings::default(),
            credential_id: None,
        };
        endpoint.options.jump_host = "edge-fw,,lab".into();
        assert!(endpoint.clone().validated().is_err());
        endpoint.options.jump_host = "netops@edge-fw".into();
        assert!(endpoint.clone().validated().is_ok());

        endpoint.logon.expect_send = vec![ExpectSend {
            expect: "".into(),
            send: "admin".into(),
            timeout_ms: None,
        }];
        assert!(endpoint.clone().validated().is_err());
        endpoint.logon.expect_send = vec![ExpectSend {
            expect: "Username:".into(),
            send: "admin\r".into(),
            timeout_ms: Some(30_000),
        }];
        assert!(endpoint.clone().validated().is_ok());
        endpoint.logon.expect_send[0].timeout_ms = Some(10);
        assert!(endpoint.clone().validated().is_err());
        endpoint.logon.expect_send[0].timeout_ms = None;
        endpoint.logon.initial_command = "show version\u{7}".into();
        assert!(endpoint.validated().is_err());
    }

    #[test]
    fn telnet_and_raw_sessions_do_not_build_openssh_commands() {
        let endpoint = Endpoint {
            host: "switch".into(),
            username: String::new(),
            port: None,
            options: SshOptions::default(),
            terminal: TerminalPreferences::default(),
            logon: LogonActions::default(),
            logging: LogSettings::default(),
            credential_id: None,
        };
        let hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(|_| {}));
        let panicked = std::panic::catch_unwind(move || endpoint.command(SessionKind::Telnet)).is_err();
        std::panic::set_hook(hook);
        assert!(panicked);
        assert_eq!(resolve_address("127.0.0.1", 23).unwrap().port(), 23);
        assert!(resolve_address("256.256.256.256", 23).is_err());
    }

    #[test]
    fn recognizes_legacy_host_key_negotiation_failure() {
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(Chunk::Data(
            b"Unable to negotiate with 75.76.161.233 port 22: no matching host key type found. Their offer: ssh-rsa,ssh-dss\r\n".to_vec(),
        ))
        .unwrap();
        tx.send(Chunk::End).unwrap();
        assert!(matches!(classify_host_key_trial(&rx), Trial::Legacy));
    }

    #[test]
    fn keeps_the_modern_attempt_on_any_other_first_output() {
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(Chunk::Data(b"Welcome to the lab switch\r\n".to_vec()))
            .unwrap();
        match classify_host_key_trial(&rx) {
            Trial::Proceed(prefix) => assert_eq!(prefix, b"Welcome to the lab switch\r\n"),
            Trial::Legacy => panic!("a clean banner must not trigger a legacy retry"),
        }
    }

    #[test]
    fn legacy_algorithms_are_only_added_for_the_retry_command() {
        let endpoint: Endpoint = serde_json::from_value::<Endpoint>(serde_json::json!({
            "host": "router", "username": "operator", "port": null
        }))
        .unwrap()
        .validated()
        .unwrap();
        let offers_legacy = |legacy: bool| {
            endpoint
                .command_with_vault(SessionKind::Ssh, false, legacy)
                .get_argv()
                .iter()
                .any(|arg| arg.to_string_lossy().contains("HostKeyAlgorithms=+ssh-rsa"))
        };
        assert!(!offers_legacy(false), "the first attempt must stay modern-only");
        assert!(offers_legacy(true), "the retry must offer the legacy algorithms");
    }

    #[test]
    fn ssh_and_sftp_require_a_username_instead_of_the_os_default() {
        assert!(needs_ssh_username(SessionKind::Ssh, ""));
        assert!(needs_ssh_username(SessionKind::Sftp, "   "));
        assert!(!needs_ssh_username(SessionKind::Ssh, "netops"));
        assert!(!needs_ssh_username(SessionKind::Local, ""));
        assert!(!needs_ssh_username(SessionKind::Telnet, ""));
    }
}
