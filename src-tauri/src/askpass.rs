use portable_pty::CommandBuilder;
use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;

const PORT: &str = "SWITCHYARD_ASKPASS_PORT";
const TOKEN: &str = "SWITCHYARD_ASKPASS_TOKEN";
const PROMPT: &str = "SWITCHYARD_ASKPASS_PROMPT";
const TOKEN_SIZE: usize = 64;
const EXPIRES: Duration = Duration::from_secs(35);
const CLIENT_TIMEOUT: Duration = Duration::from_secs(2);
const CONFIRM_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_PROMPT_SIZE: usize = 8192;

/// Confirms a first-use host key. Shared so a legacy host-key retry can reuse it.
pub type HostKeyConfirmation = Arc<dyn Fn(&str, Duration) -> bool + Send + Sync>;

pub struct Askpass(Arc<AtomicBool>);

impl Drop for Askpass {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

pub fn attach(
    command: &mut CommandBuilder,
    prompt_user: &str,
    prompt_host: &str,
    password: Zeroizing<String>,
    confirm_host_key: HostKeyConfirmation,
) -> Result<Askpass, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|_| "Could not open a local authentication channel.")?;
    listener
        .set_nonblocking(true)
        .map_err(|_| "Could not configure the local authentication channel.")?;
    let port = listener
        .local_addr()
        .map_err(|_| "Could not open a local authentication channel.")?
        .port();
    let executable =
        std::env::current_exe().map_err(|_| "Could not locate the Switchyard password helper.")?;
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    command.env("SSH_ASKPASS", executable);
    command.env("SSH_ASKPASS_REQUIRE", "force");
    command.env_remove("SSH_ASKPASS_PROMPT");
    command.env(PORT, port.to_string());
    command.env(TOKEN, &token);
    let expected = format!(
        "{prompt_user}@{}'s password:",
        prompt_host.to_ascii_lowercase()
    );
    command.env(PROMPT, &expected);

    let cancelled = Arc::new(AtomicBool::new(false));
    let state = cancelled.clone();
    thread::Builder::new()
        .name("vault-askpass".into())
        .spawn(move || {
            serve(
                listener,
                Zeroizing::new(token),
                password,
                &expected,
                &state,
                confirm_host_key,
            );
        })
        .map_err(|_| "Could not start the local password helper.")?;
    Ok(Askpass(cancelled))
}

fn serve(
    listener: TcpListener,
    token: Zeroizing<String>,
    password: Zeroizing<String>,
    expected: &str,
    cancelled: &AtomicBool,
    confirm_host_key: HostKeyConfirmation,
) {
    let mut confirmed = false;
    let mut deadline = Instant::now() + EXPIRES;
    while !cancelled.load(Ordering::Relaxed) && Instant::now() < deadline {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(CLIENT_TIMEOUT));
                let _ = stream.set_write_timeout(Some(CLIENT_TIMEOUT));
                let Ok(prompt) = read_prompt(&mut stream, token.as_bytes()) else {
                    continue;
                };
                if cancelled.load(Ordering::Relaxed) {
                    break;
                }
                if matches_prompt(&prompt, expected, false) {
                    let _ = stream.write_all(password.as_bytes());
                    break;
                }
                if is_host_key_prompt(&prompt) && !confirmed {
                    confirmed = true;
                    let accepted = confirm_host_key(&prompt, CONFIRM_TIMEOUT);
                    if !accepted
                        || cancelled.load(Ordering::Relaxed)
                        || stream.write_all(b"yes").is_err()
                    {
                        break;
                    }
                    deadline = Instant::now() + EXPIRES;
                }
            }
            Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(30))
            }
            Err(_) => break,
        }
    }
}

fn read_prompt(stream: &mut TcpStream, token: &[u8]) -> Result<String, ()> {
    let mut presented = Zeroizing::new([0u8; TOKEN_SIZE]);
    stream.read_exact(&mut *presented).map_err(|_| ())?;
    if !matches_token(&presented, token) {
        return Err(());
    }
    let mut size = [0; 2];
    stream.read_exact(&mut size).map_err(|_| ())?;
    let size = usize::from(u16::from_be_bytes(size));
    if size == 0 || size > MAX_PROMPT_SIZE {
        return Err(());
    }
    let mut prompt = vec![0; size];
    stream.read_exact(&mut prompt).map_err(|_| ())?;
    String::from_utf8(prompt).map_err(|_| ())
}

fn matches_token(presented: &[u8; TOKEN_SIZE], expected: &[u8]) -> bool {
    expected.len() == TOKEN_SIZE
        && presented
            .iter()
            .zip(expected)
            .fold(0, |diff, (a, b)| diff | (a ^ b))
            == 0
}

fn matches_prompt(prompt: &str, expected: &str, has_hint: bool) -> bool {
    !has_hint && prompt.trim_end() == expected
}

fn is_host_key_prompt(prompt: &str) -> bool {
    prompt.starts_with("The authenticity of host '")
        && prompt.contains("can't be established")
        && prompt.contains("key fingerprint ")
        && prompt
            .trim_end()
            .ends_with("Are you sure you want to continue connecting (yes/no/[fingerprint])?")
        && !prompt.chars().any(|c| c.is_control() && c != '\n')
}

pub fn is_helper() -> bool {
    std::env::var_os(PORT).is_some() && std::env::var_os(TOKEN).is_some()
}

pub fn run_helper() -> Result<(), ()> {
    let prompt = std::env::args().nth(1).ok_or(())?;
    let expected = std::env::var(PROMPT).map_err(|_| ())?;
    let hint = std::env::var_os("SSH_ASKPASS_PROMPT");
    let confirmation = is_host_key_prompt(&prompt)
        && (hint.is_none() || hint.as_deref() == Some(std::ffi::OsStr::new("confirm")));
    if prompt.len() > MAX_PROMPT_SIZE
        || (!confirmation && !matches_prompt(&prompt, &expected, hint.is_some()))
    {
        return Err(());
    }
    let token = Zeroizing::new(std::env::var(TOKEN).map_err(|_| ())?);
    if token.len() != TOKEN_SIZE || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(());
    }
    let port = std::env::var(PORT)
        .map_err(|_| ())?
        .parse()
        .map_err(|_| ())?;
    let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port).into();
    let mut stream = TcpStream::connect_timeout(&address, CLIENT_TIMEOUT).map_err(|_| ())?;
    stream
        .set_read_timeout(Some(if confirmation {
            CONFIRM_TIMEOUT + CLIENT_TIMEOUT
        } else {
            CLIENT_TIMEOUT
        }))
        .map_err(|_| ())?;
    stream
        .set_write_timeout(Some(CLIENT_TIMEOUT))
        .map_err(|_| ())?;
    stream.write_all(token.as_bytes()).map_err(|_| ())?;
    stream
        .write_all(&(prompt.len() as u16).to_be_bytes())
        .map_err(|_| ())?;
    stream.write_all(prompt.as_bytes()).map_err(|_| ())?;
    let mut password = Zeroizing::new(Vec::new());
    stream
        .take(1024)
        .read_to_end(&mut password)
        .map_err(|_| ())?;
    if (confirmation && password.as_slice() != b"yes")
        || password.is_empty()
        || password.len() > 1023
        || password.iter().any(|byte| [0, b'\r', b'\n'].contains(byte))
    {
        return Err(());
    }
    let mut stdout = io::stdout().lock();
    stdout.write_all(&password).map_err(|_| ())?;
    stdout.flush().map_err(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOST_KEY_PROMPT: &str = "The authenticity of host 'core.example (192.0.2.10)' can't be established.\nED25519 key fingerprint is: SHA256:example\nThis key is not known by any other names.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ";

    #[test]
    fn first_use_confirmation_does_not_match_changed_keys_or_passwords() {
        assert!(is_host_key_prompt(HOST_KEY_PROMPT));
        assert!(is_host_key_prompt(&HOST_KEY_PROMPT.replace(
            "key fingerprint is: SHA256",
            "key fingerprint is SHA256"
        )));
        assert!(!is_host_key_prompt(
            "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!"
        ));
        assert!(!is_host_key_prompt("operator@core.example's password:"));
        assert!(!is_host_key_prompt(
            &HOST_KEY_PROMPT.replace("SHA256:example", "SHA256:example\x1b")
        ));
    }

    #[test]
    fn broker_confirms_first_use_separately_from_password_delivery() {
        let expected = "operator@core.example's password:";
        let token = "a".repeat(TOKEN_SIZE);
        for accepted in [true, false] {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            listener.set_nonblocking(true).unwrap();
            let address = listener.local_addr().unwrap();
            thread::scope(|scope| {
                scope.spawn(|| {
                    serve(
                        listener,
                        Zeroizing::new(token.clone()),
                        Zeroizing::new("test password".to_owned()),
                        expected,
                        &AtomicBool::new(false),
                        Arc::new(move |prompt: &str, _: Duration| {
                            assert_eq!(prompt, HOST_KEY_PROMPT);
                            accepted
                        }),
                    );
                });
                let request = |prompt: &str| {
                    let mut stream = TcpStream::connect(address).unwrap();
                    stream.set_read_timeout(Some(CLIENT_TIMEOUT)).unwrap();
                    stream.write_all(token.as_bytes()).unwrap();
                    stream
                        .write_all(&(prompt.len() as u16).to_be_bytes())
                        .unwrap();
                    stream.write_all(prompt.as_bytes()).unwrap();
                    let mut response = String::new();
                    stream.read_to_string(&mut response).unwrap();
                    response
                };
                assert_eq!(request(HOST_KEY_PROMPT), if accepted { "yes" } else { "" });
                if accepted {
                    assert_eq!(request(expected), "test password");
                }
            });
        }
    }

    #[test]
    fn only_the_expected_direct_password_prompt_matches() {
        let expected = "operator@core.example's password:";
        assert!(matches_prompt(
            "operator@core.example's password: ",
            expected,
            false
        ));
        assert!(!matches_prompt(
            "operator@other.example's password: ",
            expected,
            false
        ));
        assert!(!matches_prompt(
            "Are you sure you want to continue connecting?",
            expected,
            true
        ));
        assert!(!matches_prompt(
            "Enter passphrase for key:",
            expected,
            false
        ));
        assert!(!matches_prompt(expected, expected, true));
    }
}
