//! Reads the saved logins a settings export carries.
//!
//! Current exports write saved passwords as `03:<hex>` (bcrypt-pbkdf key
//! derivation + AES-256-CBC) or `02:<hex>` (SHA-256 key + AES-256-CBC). The
//! plaintext is framed as `<u32 little-endian length><utf-8 bytes><SHA-256>` and
//! padded with random bytes to the AES block size.
//!
//! The `03:` derivation uses an empty passphrase when the source machine had no
//! configuration passphrase, which is the common case; exports made with a
//! passphrase need that passphrase to be supplied. `bcrypt-pbkdf` upstream rejects
//! an empty passphrase, so the derivation is implemented here against the same
//! `blowfish` primitives it is built from.
//!
//! Secrets are decrypted in Rust and handed straight to the system credential
//! store: no plaintext password crosses the IPC boundary into the web view.

use aes::Aes256;
use blowfish::Blowfish;
use cbc::cipher::{BlockModeDecrypt, KeyIvInit, block_padding::NoPadding};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256, Sha512};
use tauri::Manager;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::vault::{Vault, validate_password};

/// Ciphertext accepted from a settings export. Anything longer is refused.
const MAX_SECRET_HEX: usize = 8 * 1024;
/// The key derivation yields a 48-byte block: a 32-byte AES key followed by its IV.
const DERIVED_LEN: usize = 48;
const BCRYPT_ROUNDS: u32 = 16;
const BCRYPT_OUTPUT: usize = 32;
const BCRYPT_SEED: &[u8; BCRYPT_OUTPUT] = b"OxychromaticBlowfishSwatDynamite";
/// SHA-256 digest length written into every framed plaintext.
const DIGEST_LEN: usize = 32;

fn bad_secret() -> String {
    "A saved password in this export could not be read.".into()
}

fn hex_decode(text: &str) -> Result<Vec<u8>, String> {
    if text.is_empty() || text.len() > MAX_SECRET_HEX || !text.len().is_multiple_of(2) {
        return Err(bad_secret());
    }
    let mut bytes = Vec::with_capacity(text.len() / 2);
    for pair in text.as_bytes().as_chunks::<2>().0 {
        let high = (pair[0] as char).to_digit(16).ok_or_else(bad_secret)?;
        let low = (pair[1] as char).to_digit(16).ok_or_else(bad_secret)?;
        bytes.push((high * 16 + low) as u8);
    }
    Ok(bytes)
}

/// OpenSSH's `bcrypt_pbkdf`, including its non-linear output interleave.
fn bcrypt_pbkdf(passphrase: &[u8], salt: &[u8], rounds: u32, output: &mut [u8]) {
    let passphrase = Sha512::digest(passphrase);
    let stride = output.len().div_ceil(BCRYPT_OUTPUT);
    let mut memory = vec![[0u8; BCRYPT_OUTPUT]; stride];
    for (block, slot) in memory.iter_mut().enumerate() {
        let counter = (block as u32 + 1).to_be_bytes();
        let mut digest = Sha512::new();
        digest.update(salt);
        digest.update(counter);
        let mut current = bcrypt_hash(passphrase.as_ref(), digest.finalize().as_ref());
        let mut accumulator = current;
        for _ in 1..rounds {
            let hashed = Sha512::digest(current);
            current = bcrypt_hash(passphrase.as_ref(), hashed.as_ref());
            for (slot, byte) in accumulator.iter_mut().zip(current) {
                *slot ^= byte;
            }
        }
        *slot = accumulator;
    }
    for index in 0..output.len() {
        output[index] = memory[index % stride][index / stride];
    }
}

/// The expensive Blowfish hash bcrypt uses as its PRF.
fn bcrypt_hash(passphrase: &[u8], salt: &[u8]) -> [u8; BCRYPT_OUTPUT] {
    let mut state = Blowfish::bc_init_state();
    state.salted_expand_key(salt, passphrase);
    for _ in 0..64 {
        state.bc_expand_key(salt);
        state.bc_expand_key(passphrase);
    }
    let mut words = [0u32; 8];
    for (index, word) in words.iter_mut().enumerate() {
        *word = u32::from_be_bytes(BCRYPT_SEED[index * 4..(index + 1) * 4].try_into().unwrap());
    }
    for _ in 0..64 {
        for index in (0..words.len()).step_by(2) {
            let [left, right] = state.bc_encrypt([words[index], words[index + 1]]);
            words[index] = left;
            words[index + 1] = right;
        }
    }
    let mut output = [0u8; BCRYPT_OUTPUT];
    for (index, word) in words.iter().enumerate() {
        output[index * 4..(index + 1) * 4].copy_from_slice(&word.to_le_bytes());
    }
    output
}

fn aes_decrypt(key: &[u8], iv: &[u8], body: &[u8]) -> Result<Vec<u8>, String> {
    if body.is_empty() || !body.len().is_multiple_of(16) {
        return Err(bad_secret());
    }
    let mut buffer = body.to_vec();
    let plaintext = cbc::Decryptor::<Aes256>::new_from_slices(key, iv)
        .map_err(|_| bad_secret())?
        .decrypt_padded::<NoPadding>(&mut buffer)
        .map_err(|_| bad_secret())?;
    Ok(plaintext.to_vec())
}

/// Decrypt one `03:`/`02:` value from a settings export or config file.
pub fn decrypt_secret(secret: &str, passphrase: &str) -> Result<Zeroizing<String>, String> {
    let (prefix, body) = secret.split_once(':').ok_or_else(bad_secret)?;
    let body = hex_decode(body)?;
    let plaintext = match prefix {
        "03" => {
            if body.len() < 16 {
                return Err(bad_secret());
            }
            let (salt, body) = body.split_at(16);
            let mut derived = Zeroizing::new([0u8; DERIVED_LEN]);
            bcrypt_pbkdf(passphrase.as_bytes(), salt, BCRYPT_ROUNDS, &mut derived[..]);
            let derived = &derived[..];
            let (key, iv) = derived.split_at(32);
            Zeroizing::new(aes_decrypt(key, iv, body)?)
        }
        "02" => {
            let mut key = Zeroizing::new([0u8; DIGEST_LEN]);
            key.copy_from_slice(Sha256::digest(passphrase.as_bytes()).as_ref());
            Zeroizing::new(aes_decrypt(&key[..], &[0u8; 16], &body)?)
        }
        _ => return Err(bad_secret()),
    };

    if plaintext.len() < 4 + DIGEST_LEN {
        return Err(bad_secret());
    }
    let length = u32::from_le_bytes(plaintext[..4].try_into().unwrap()) as usize;
    if length > plaintext.len() - 4 - DIGEST_LEN {
        return Err(bad_secret());
    }
    let value = &plaintext[4..4 + length];
    let checksum = &plaintext[4 + length..4 + length + DIGEST_LEN];
    if &Sha256::digest(value)[..] != checksum {
        return Err(bad_secret());
    }
    let text = std::str::from_utf8(value).map_err(|_| bad_secret())?;
    Ok(Zeroizing::new(text.to_owned()))
}

/// One login lifted out of a settings export by the web view.
#[derive(Deserialize)]
pub struct ExportedLogin {
    /// Export-internal reference the web view uses to bind devices.
    #[serde(default)]
    pub name: String,
    pub username: String,
    pub secret: Option<String>,
    /// Set for the export's shared Credentials store; the sessions that point at
    /// one of those logins share it instead of owning it.
    #[serde(default)]
    pub shared: bool,
}

#[derive(Serialize)]
pub struct LoginImport {
    /// One entry per submitted login: the vault id, or `None` when the password
    /// could not be decrypted or the values were unusable.
    pub ids: Vec<Option<Uuid>>,
    pub imported: usize,
    /// Logins whose password needs the export's configuration passphrase.
    pub locked: usize,
    /// Logins with a username or password the connection code cannot use.
    pub skipped: usize,
}

#[tauri::command]
pub async fn import_settings_logins(
    app: tauri::AppHandle,
    passphrase: String,
    logins: Vec<ExportedLogin>,
) -> Result<LoginImport, String> {
    if logins.len() > 5000 {
        return Err("Import up to 5,000 saved logins at a time.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let vault = app.state::<Vault>();
        let mut ids = Vec::with_capacity(logins.len());
        let mut imported = 0;
        let mut locked = 0;
        let mut skipped = 0;
        for login in logins {
            let username = login.username.trim();
            let usable = login
                .secret
                .as_deref()
                .filter(|secret| !secret.is_empty())
                .filter(|_| crate::ssh::valid_username(username))
                .map(|secret| decrypt_secret(secret, &passphrase));
            let Some(secret) = usable else {
                skipped += 1;
                ids.push(None);
                continue;
            };
            let password = match secret {
                Ok(password) => password,
                Err(_) => {
                    locked += 1;
                    ids.push(None);
                    continue;
                }
            };
            match validate_password(&password) {
                Ok(()) => {}
                Err(_) => {
                    skipped += 1;
                    ids.push(None);
                    continue;
                }
            }
            let scope = if login.shared {
                crate::vault::CredentialScope::Shared
            } else {
                crate::vault::CredentialScope::Session
            };
            match vault.import_login(&login.name, username, &password, scope) {
                Ok(id) => {
                    imported += 1;
                    ids.push(Some(id));
                }
                Err(error) => return Err(error),
            }
        }
        Ok(LoginImport {
            ids,
            imported,
            locked,
            skipped,
        })
    })
    .await
    .map_err(|_| "Could not complete the saved login import.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    // Vectors generated with an independent implementation of the export format's
    // "Password V2" scheme (HyperSine's python cipher) using a fixed salt.
    const SALT_HEAD: &str = "03:00112233445566778899aabbccddeeff";

    #[test]
    fn decrypts_empty_passphrase_secrets() {
        let vector = format!(
            "{SALT_HEAD}3cfe4b43057625e906851a53352686ed071c84ed774efc2ece744fa16c8e7d6abf895758f85c4f7923587ff2b4d0a21e9146797e8bab107bec0ad34df4c073d6"
        );
        assert_eq!(
            decrypt_secret(&vector, "").unwrap().as_str(),
            "switchyard-test"
        );
    }

    #[test]
    fn decrypts_passphrase_and_unicode_secrets() {
        let vector = format!(
            "{SALT_HEAD}038e435b1acf76624e0286e7945d81e6b82c41e482d12b3b40ce61ceff6281a6d66b62a48c817140df314dc0d611c3f016f6845cf3fb3291d0be269a6644752e"
        );
        assert_eq!(
            decrypt_secret(&vector, "correct horse").unwrap().as_str(),
            "p@ss w0rd \u{2713}"
        );
        assert!(decrypt_secret(&vector, "").is_err());
        assert!(decrypt_secret(&vector, "correct hors").is_err());
    }

    #[test]
    fn decrypts_two_prefix_secrets() {
        let vector = "02:c635dad80a7ed8f128d574ef299868c5b337db777af6ad37ca77c39f116d8cbcfbcd0790e62cc2f01d762c21cdcb9aa5709a8824797f28f56b19e21a0593758c";
        assert_eq!(decrypt_secret(vector, "").unwrap().as_str(), "legacy-two");
    }

    #[test]
    fn round_trips_an_empty_password() {
        let vector = format!(
            "{SALT_HEAD}25ecfbe97d0e1b37c76850817725abe46e623629fdfc37f754ac3b2a7172bdd1b84e9c6fcc418014d74c484c5ca0d92b"
        );
        assert_eq!(decrypt_secret(&vector, "").unwrap().as_str(), "");
    }

    #[test]
    fn rejects_malformed_or_truncated_values() {
        assert!(decrypt_secret("", "").is_err());
        assert!(decrypt_secret("04:00", "").is_err());
        assert!(decrypt_secret("03:", "").is_err());
        assert!(decrypt_secret(&format!("{SALT_HEAD}00"), "").is_err());
        assert!(decrypt_secret(&format!("{SALT_HEAD}zz"), "").is_err());
        assert!(decrypt_secret(&format!("{SALT_HEAD}{}", "00".repeat(20)), "").is_err());
    }

    #[test]
    fn derived_keys_match_bcrypt_pbkdf_across_strides() {
        // 64 bytes spans two bcrypt strides, exercising the output interleave.
        let mut derived = [0u8; 64];
        bcrypt_pbkdf(b"", b"0123456789abcdef", BCRYPT_ROUNDS, &mut derived);
        assert_eq!(
            hex(&derived),
            "c1e0e60fa652001f90c2e06d08e5bac13893c5e096dbb0b3fb49c7b1a3968a61\
             cf967b48a033c5007bc4b48de2a99288f0314707cb2c5a9e8c71bb498b2f4a1c"
        );
        let mut key = [0u8; 48];
        bcrypt_pbkdf(
            b"long passphrase",
            b"0123456789abcdef",
            BCRYPT_ROUNDS,
            &mut key,
        );
        assert_eq!(
            hex(&key),
            "255c7ba1b2a4da306642492ffd5a64f250b3e74138ebe8cf5dc70d7d66b26395\
             0b52783efa490878e55999f496e434cc"
        );
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }
}
