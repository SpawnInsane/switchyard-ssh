use crate::{askpass::Askpass, vault::Vault};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use serial2::{CharSize, FlowControl, Parity, SerialPort, Settings, StopBits};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Write},
    net::Ipv6Addr,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};
use tauri::{Manager, ipc::Channel};
use uuid::Uuid;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct Endpoint {
    host: String,
    pub(crate) username: String,
    pub(crate) port: Option<u16>,
    #[serde(default)]
    options: SshOptions,
    #[serde(default)]
    terminal: TerminalPreferences,
    #[serde(
        default,
        rename = "credentialId",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) credential_id: Option<Uuid>,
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

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum TerminalType {
    #[serde(rename = "xterm-256color")]
    Xterm256,
    Xterm,
    #[serde(rename = "vt100")]
    Vt100,
    Linux,
}

impl TerminalType {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Xterm256 => "xterm-256color",
            Self::Xterm => "xterm",
            Self::Vt100 => "vt100",
            Self::Linux => "linux",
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
    tcp_forward: Option<TcpForward>,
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

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionKind {
    #[default]
    Ssh,
    Sftp,
    Local,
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
        Ok(self)
    }

    fn command(&self, kind: SessionKind) -> CommandBuilder {
        self.command_with_vault(kind, false)
    }

    fn command_with_vault(&self, kind: SessionKind, using_vault: bool) -> CommandBuilder {
        let (program, port_flag) = match kind {
            SessionKind::Ssh => (executable("ssh"), "-p"),
            SessionKind::Sftp => (executable("sftp"), "-P"),
            SessionKind::Local => unreachable!("local sessions do not use an endpoint"),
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
        // Accept one trusted OpenSSH alias. Full proxy syntax belongs in ssh_config.
        if !self.jump_host.is_empty()
            && (self.jump_host.len() > 253
                || !self.jump_host.as_bytes()[0].is_ascii_alphanumeric()
                || !self
                    .jump_host
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte)))
        {
            return Err("Enter a hostname or OpenSSH alias for the jump host.".into());
        }
        if self
            .keep_alive
            .is_some_and(|seconds| !(1..=3600).contains(&seconds))
            || self.socks_port == Some(0)
        {
            return Err("Use a keepalive of 1–3600 seconds and a SOCKS port of 1–65535.".into());
        }
        if let Some(forward) = &mut self.tcp_forward {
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
            if let Some(forward) = &self.tcp_forward {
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
            if self.socks_port.is_some() || self.tcp_forward.is_some() {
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

type SessionLog = Arc<Mutex<Option<(File, std::path::PathBuf)>>>;

struct Session {
    master: Option<Box<dyn MasterPty + Send>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    stop: SessionStop,
    log: SessionLog,
    _askpass: Option<Askpass>,
}

enum SessionStop {
    Process(Box<dyn ChildKiller + Send + Sync>),
    Serial(Arc<AtomicBool>),
}

impl SessionStop {
    fn stop(&mut self) -> std::io::Result<()> {
        match self {
            Self::Process(killer) => killer.kill(),
            Self::Serial(cancelled) => {
                cancelled.store(true, Ordering::Relaxed);
                Ok(())
            }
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
        }
        Ok(())
    }

    pub fn close_all(&self) {
        if let Ok(mut sessions) = self.0.lock() {
            for session in sessions.values_mut() {
                let _ = session.stop.stop();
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
        let (command, askpass) = match kind {
            SessionKind::Local => (local_shell(), None),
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
                    let mut command = endpoint.command_with_vault(kind, true);
                    let dialog_app = app.clone();
                    let host = endpoint.host.clone();
                    let broker = crate::askpass::attach(
                        &mut command,
                        &endpoint.username,
                        &endpoint.host,
                        password,
                        move |prompt, timeout| {
                            use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

                            let (respond, response) = std::sync::mpsc::channel();
                            dialog_app.dialog()
                                .message(format!("Verify the fingerprint against a trusted source before accepting.\n\n{}", prompt.trim_end()))
                                .title(format!("Verify SSH host key for {host}"))
                                .kind(MessageDialogKind::Warning)
                                .buttons(MessageDialogButtons::OkCancelCustom("Trust host key".into(), "Cancel".into()))
                                .show(move |accepted| { let _ = respond.send(accepted); });
                            response.recv_timeout(timeout).unwrap_or(false)
                        },
                    )?;
                    (command, Some(broker))
                } else {
                    (endpoint.command(kind), None)
                }
            }
        };
        start_process(&app.state::<Sessions>(), command, askpass, size, output)
    })
    .await
    .map_err(|_| "Could not start the terminal session.")?
}

fn start_process(
    state: &Sessions,
    command: CommandBuilder,
    askpass: Option<Askpass>,
    size: PtySize,
    output: Channel<SessionEvent>,
) -> Result<Uuid, String> {
    let program = command.get_argv()[0].to_string_lossy().into_owned();
    let mut sessions = state.0.lock().map_err(|err| err.to_string())?;
    if sessions.len() >= 16 {
        return Err("Close an open session before starting another.".into());
    }

    let pair = native_pty_system()
        .openpty(size)
        .map_err(|err| format!("Could not open a terminal: {err}"))?;
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|err| err.to_string())?;
    let writer = pair.master.take_writer().map_err(|err| err.to_string())?;
    let mut child = pair.slave.spawn_command(command).map_err(|err| {
        format!("Could not start {program}. Check that it is installed and available. ({err})")
    })?;
    drop(pair.slave);

    let id = Uuid::new_v4();
    let log = SessionLog::default();
    sessions.insert(
        id,
        Session {
            master: Some(pair.master),
            writer: Arc::new(Mutex::new(writer)),
            stop: SessionStop::Process(child.clone_killer()),
            log: log.clone(),
            _askpass: askpass,
        },
    );
    drop(sessions);

    let state = state.clone();
    let reader_state = state.clone();
    let event_sink = output.clone();
    let worker = thread::Builder::new()
        .name("ssh-output".into())
        .spawn(move || {
            let mut buffer = [0; 16 * 1024];
            let mut receiver_open = true;
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(len) if receiver_open => {
                        if !send_output(&event_sink, &log, &buffer[..len]) {
                            receiver_open = false;
                            let _ = reader_state.close(id);
                        }
                    }
                    Ok(_) => {}
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });
    let worker = match worker {
        Ok(worker) => worker,
        Err(err) => {
            let _ = state.close(id);
            state.remove(id);
            let _ = child.wait();
            return Err(format!("Could not start reading the terminal: {err}"));
        }
    };

    let waiter_state = state.clone();
    let waiter = thread::Builder::new()
        .name("ssh-exit".into())
        .spawn(move || {
            let status = match child.wait() {
                Ok(exit) => exit.to_string(),
                Err(err) => format!("Could not read SSH exit status: {err}"),
            };
            // ConPTY can keep its output pipe open until the master closes.
            waiter_state.remove(id);
            let _ = worker.join();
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

fn log_output(log: &SessionLog, bytes: &[u8]) -> Result<(), String> {
    let mut log = log.lock().map_err(|err| err.to_string())?;
    if let Some((file, _)) = log.as_mut()
        && let Err(err) = file.write_all(bytes)
    {
        *log = None;
        return Err(format!("Session logging stopped: {err}"));
    }
    Ok(())
}

#[tauri::command]
pub fn set_session_logging(
    app: tauri::AppHandle,
    state: tauri::State<'_, Sessions>,
    id: Uuid,
    enabled: bool,
) -> Result<Option<String>, String> {
    let log = state
        .0
        .lock()
        .map_err(|err| err.to_string())?
        .get(&id)
        .ok_or("This session has ended.")?
        .log
        .clone();
    let mut log = log.lock().map_err(|err| err.to_string())?;
    if !enabled {
        *log = None;
        return Ok(None);
    }
    if let Some((_, path)) = log.as_ref() {
        return Ok(Some(path.to_string_lossy().into_owned()));
    }
    let directory = app.path().app_log_dir().map_err(|err| err.to_string())?;
    std::fs::create_dir_all(&directory)
        .map_err(|err| format!("Could not create log directory: {err}"))?;
    let path = directory.join(format!("session-{id}-{}.log", Uuid::new_v4()));
    let mut builder = std::fs::OpenOptions::new();
    builder.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        builder.mode(0o600);
    }
    let file = builder
        .open(&path)
        .map_err(|err| format!("Could not create session log: {err}"))?;
    *log = Some((file, path.clone()));
    Ok(Some(path.to_string_lossy().into_owned()))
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
    if let Some(session) = state.0.lock().map_err(|err| err.to_string())?.get(&id)
        && let Some(master) = &session.master
    {
        master.resize(size).map_err(|err| err.to_string())?;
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
                credential_id: None,
                port: Some(0)
            }
            .validated()
            .is_err()
        );
    }
}
