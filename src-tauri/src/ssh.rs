use base64::{Engine as _, engine::general_purpose::STANDARD};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::Ipv6Addr,
    sync::{Arc, Mutex},
    thread,
};
use tauri::ipc::Channel;
use uuid::Uuid;

#[derive(Clone, Deserialize, Serialize)]
pub struct Endpoint {
    host: String,
    username: String,
    port: Option<u16>,
}

impl Endpoint {
    pub fn validated(mut self) -> Result<Self, String> {
        let host = self.host.trim();
        self.host = host
            .strip_prefix('[')
            .and_then(|part| part.strip_suffix(']'))
            .filter(|part| part.parse::<Ipv6Addr>().is_ok())
            .unwrap_or(host)
            .to_owned();

        let hostname = self
            .host
            .split_once('%')
            .map_or(self.host.as_str(), |(host, _)| host);
        let ipv6 = hostname.parse::<Ipv6Addr>().is_ok()
            && self.host.split_once('%').is_none_or(|(_, zone)| {
                !zone.is_empty()
                    && zone
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
            });
        let dns = self
            .host
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
            && self
                .host
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte));
        if self.host.len() > 253 || !(dns || ipv6) {
            return Err("Enter a hostname, SSH config alias, or IPv4/IPv6 address.".into());
        }

        self.username = self.username.trim().to_owned();
        if self.username.len() > 128
            || !self
                .username
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_.@-".contains(&byte))
            || self.username.starts_with('-')
        {
            return Err("Enter a valid SSH username.".into());
        }
        if self.port == Some(0) {
            return Err("The SSH port must be between 1 and 65535.".into());
        }
        Ok(self)
    }

    fn command(&self) -> CommandBuilder {
        let mut command = CommandBuilder::new(ssh_executable());
        command.args([
            "-tt",
            "-o",
            "StrictHostKeyChecking=ask",
            "-o",
            "ConnectTimeout=15",
        ]);
        if let Some(port) = self.port {
            command.arg("-p");
            command.arg(port.to_string());
        }
        if !self.username.is_empty() {
            command.args(["-l", &self.username]);
        }
        command.args(["--", &self.host]);
        command.env("TERM", "xterm-256color");
        command.env("SSH_ASKPASS_REQUIRE", "never");
        command
    }
}

fn ssh_executable() -> &'static str {
    if cfg!(windows) { "ssh.exe" } else { "ssh" }
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Clone, Default)]
pub struct Sessions(Arc<Mutex<HashMap<Uuid, Session>>>);

impl Sessions {
    fn close(&self, id: Uuid) -> Result<(), String> {
        if let Some(session) = self.0.lock().map_err(|err| err.to_string())?.get_mut(&id) {
            session
                .killer
                .kill()
                .map_err(|err| format!("Could not stop SSH: {err}"))?;
        }
        Ok(())
    }

    pub fn close_all(&self) {
        if let Ok(mut sessions) = self.0.lock() {
            for session in sessions.values_mut() {
                let _ = session.killer.kill();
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
pub fn start_session(
    state: tauri::State<'_, Sessions>,
    endpoint: Endpoint,
    cols: u16,
    rows: u16,
    output: Channel<SessionEvent>,
) -> Result<Uuid, String> {
    let endpoint = endpoint.validated()?;
    let mut sessions = state.0.lock().map_err(|err| err.to_string())?;
    if sessions.len() >= 16 {
        return Err("Close an open SSH session before starting another.".into());
    }

    let pair = native_pty_system()
        .openpty(terminal_size(cols, rows)?)
        .map_err(|err| format!("Could not open a terminal: {err}"))?;
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|err| err.to_string())?;
    let writer = pair.master.take_writer().map_err(|err| err.to_string())?;
    let mut child = pair
        .slave
        .spawn_command(endpoint.command())
        .map_err(|err| {
            format!(
                "Could not start OpenSSH. Make sure {} is available on PATH. ({err})",
                ssh_executable()
            )
        })?;
    drop(pair.slave);

    let id = Uuid::new_v4();
    sessions.insert(
        id,
        Session {
            master: pair.master,
            writer: Arc::new(Mutex::new(writer)),
            killer: child.clone_killer(),
        },
    );
    drop(sessions);

    let state = state.inner().clone();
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
                        if event_sink
                            .send(SessionEvent::Output {
                                data: STANDARD.encode(&buffer[..len]),
                            })
                            .is_err()
                        {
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
    if let Some(session) = state.0.lock().map_err(|err| err.to_string())?.get(&id) {
        session.master.resize(size).map_err(|err| err.to_string())?;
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
    fn accepts_aliases_and_ipv6_as_literal_destinations() {
        let endpoint = Endpoint {
            host: " [2001:db8::2] ".into(),
            username: " netops ".into(),
            port: Some(2222),
        }
        .validated()
        .unwrap();
        assert_eq!(endpoint.host, "2001:db8::2");
        let command = endpoint.command();
        let args = command.get_argv();
        assert!(args.ends_with(&[
            "-p".into(),
            "2222".into(),
            "-l".into(),
            "netops".into(),
            "--".into(),
            "2001:db8::2".into()
        ]));

        let alias = Endpoint {
            host: "branch-fw".into(),
            username: "".into(),
            port: None,
        }
        .validated()
        .unwrap();
        let command = alias.command();
        let args = command.get_argv();
        assert!(args.ends_with(&["--".into(), "branch-fw".into()]));
        assert!(!args.iter().any(|arg| arg == "-p" || arg == "-l"));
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
                port: Some(22)
            }
            .validated()
            .is_err()
        );
        assert!(
            Endpoint {
                host: "router".into(),
                username: "".into(),
                port: Some(0)
            }
            .validated()
            .is_err()
        );
    }
}
