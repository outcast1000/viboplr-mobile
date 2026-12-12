//! Encrypts and decrypts short secrets (server tokens and passwords) with an
//! AES-256-GCM key that lives in Android Keystore and never leaves it. The
//! database stores only the ciphertext this returns.
//!
//! Called from the Rust core only, from blocking threads: each call waits for
//! the Kotlin side to answer. There is no fallback off Android: storing a
//! credential anywhere else would put it in plain text, so it fails instead.

use serde::{Deserialize, Serialize};
use tauri::{plugin::TauriPlugin, Manager, Runtime};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.alex.viboplr.secrets";

/// What an encrypted value starts with, so a stored value that is not one of
/// ours (a row written before encryption, or by another build) is refused
/// rather than handed to a server as if it were the secret.
pub const CIPHERTEXT_PREFIX: &str = "ks1:";

pub struct Secrets<R: Runtime> {
    #[cfg(target_os = "android")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "android"))]
    _marker: std::marker::PhantomData<fn() -> R>,
}

#[derive(Serialize)]
struct EncryptArgs<'a> {
    plaintext: &'a str,
}

#[derive(Serialize)]
struct DecryptArgs<'a> {
    ciphertext: &'a str,
}

#[derive(Deserialize)]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
struct EncryptReply {
    ciphertext: String,
}

#[derive(Deserialize)]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
struct DecryptReply {
    plaintext: String,
}

impl<R: Runtime> Secrets<R> {
    /// `plaintext` → `ks1:<base64(iv ‖ ciphertext ‖ tag)>`.
    pub fn encrypt(&self, plaintext: &str) -> Result<String, String> {
        #[cfg(target_os = "android")]
        {
            let reply: EncryptReply = self
                .handle
                .run_mobile_plugin("encrypt", EncryptArgs { plaintext })
                .map_err(|e| format!("could not encrypt the credential: {e}"))?;
            Ok(reply.ciphertext)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = EncryptArgs { plaintext };
            Err(unsupported())
        }
    }

    /// The reverse of [`Secrets::encrypt`].
    pub fn decrypt(&self, ciphertext: &str) -> Result<String, String> {
        if !ciphertext.starts_with(CIPHERTEXT_PREFIX) {
            return Err("the stored credential is not encrypted; sign in to this server again".into());
        }
        #[cfg(target_os = "android")]
        {
            let reply: DecryptReply = self
                .handle
                .run_mobile_plugin("decrypt", DecryptArgs { ciphertext })
                .map_err(|e| format!("could not read the stored credential (sign in to this server again): {e}"))?;
            Ok(reply.plaintext)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = DecryptArgs { ciphertext };
            Err(unsupported())
        }
    }
}

#[cfg(not(target_os = "android"))]
fn unsupported() -> String {
    "credential storage needs Android Keystore, so servers can only be added on Android".into()
}

/// `app.secrets()` from anywhere that holds the app handle.
pub trait SecretsExt<R: Runtime> {
    fn secrets(&self) -> &Secrets<R>;
}

impl<R: Runtime, T: Manager<R>> SecretsExt<R> for T {
    fn secrets(&self) -> &Secrets<R> {
        self.state::<Secrets<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("vibo-secrets")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let secrets = Secrets { handle: _api.register_android_plugin(PLUGIN_IDENTIFIER, "SecretsPlugin")? };
            #[cfg(not(target_os = "android"))]
            let secrets = Secrets::<R> { _marker: std::marker::PhantomData };
            app.manage(secrets);
            Ok(())
        })
        .build()
}
