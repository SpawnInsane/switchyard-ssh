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
    command.env(
        PROMPT,
        format!(
            "{prompt_user}@{}'s password:",
            prompt_host.to_ascii_lowercase()
        ),
    );

    let cancelled = Arc::new(AtomicBool::new(false));
    let state = cancelled.clone();
    thread::Builder::new()
        .name("vault-askpass".into())
        .spawn(move || {
            serve(listener, Zeroizing::new(token), password, &state);
        })
        .map_err(|_| "Could not start the local password helper.")?;
    Ok(Askpass(cancelled))
}

fn serve(
    listener: TcpListener,
    token: Zeroizing<String>,
    password: Zeroizing<String>,
    cancelled: &AtomicBool,
) {
    let deadline = Instant::now() + EXPIRES;
    while !cancelled.load(Ordering::Relaxed) && Instant::now() < deadline {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(CLIENT_TIMEOUT));
                let _ = stream.set_write_timeout(Some(CLIENT_TIMEOUT));
                let mut presented = Zeroizing::new([0u8; TOKEN_SIZE]);
                if stream.read_exact(&mut *presented).is_ok()
                    && matches_token(&presented, token.as_bytes())
                {
                    if !cancelled.load(Ordering::Relaxed) {
                        let _ = stream.write_all(password.as_bytes());
                    }
                    break;
                }
            }
            Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(30))
            }
            Err(_) => break,
        }
    }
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

pub fn is_helper() -> bool {
    std::env::var_os(PORT).is_some() && std::env::var_os(TOKEN).is_some()
}

pub fn run_helper() -> Result<(), ()> {
    let prompt = std::env::args().nth(1).ok_or(())?;
    let expected = std::env::var(PROMPT).map_err(|_| ())?;
    if !matches_prompt(
        &prompt,
        &expected,
        std::env::var_os("SSH_ASKPASS_PROMPT").is_some(),
    ) {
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
        .set_read_timeout(Some(CLIENT_TIMEOUT))
        .map_err(|_| ())?;
    stream
        .set_write_timeout(Some(CLIENT_TIMEOUT))
        .map_err(|_| ())?;
    stream.write_all(token.as_bytes()).map_err(|_| ())?;
    let mut password = Zeroizing::new(Vec::new());
    stream
        .take(1024)
        .read_to_end(&mut password)
        .map_err(|_| ())?;
    if password.is_empty()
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
