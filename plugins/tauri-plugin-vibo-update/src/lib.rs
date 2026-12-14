//! Installs Vibo's own update: an APK the core downloaded from the app's
//! GitHub releases and checked (`src-tauri/src/app_update.rs`). The desktop
//! uses `tauri-plugin-updater`, which has no Android side; here Android's
//! PackageInstaller does the install, and Android itself refuses an APK that
//! isn't signed with the installed app's key.
//!
//! Called from the Rust core only, from a blocking thread: [`Installer::install`]
//! returns once the install is over (or Android ends the process to finish it).

use serde::{Deserialize, Serialize};
use tauri::{plugin::TauriPlugin, Manager, Runtime};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.alex.viboplr.update";

/// How an install ended, when it ended without an error.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallStatus {
    /// Installed. Rarely seen: Android usually ends the process first.
    Installed,
    /// The user tapped Cancel in Android's install dialog.
    Cancelled,
    /// The user didn't allow Vibo to install apps.
    NotAllowed,
}

#[derive(Deserialize)]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
struct Reply {
    status: InstallStatus,
}

#[derive(Serialize)]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
struct InstallArgs<'a> {
    path: &'a str,
}

pub struct Installer<R: Runtime> {
    #[cfg(target_os = "android")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "android"))]
    _marker: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Installer<R> {
    /// Install the APK at `path` (in the app's cache directory). Asks the user
    /// to allow installs first if they haven't, then shows Android's dialog.
    pub fn install(&self, path: &str) -> Result<InstallStatus, String> {
        #[cfg(target_os = "android")]
        {
            let reply: Reply = self
                .handle
                .run_mobile_plugin("install", InstallArgs { path })
                .map_err(|e| e.to_string())?;
            Ok(reply.status)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = path;
            Err("installing updates needs Android".into())
        }
    }
}

/// `app.update_installer()` from anywhere that holds the app handle.
pub trait UpdateExt<R: Runtime> {
    fn update_installer(&self) -> &Installer<R>;
}

impl<R: Runtime, T: Manager<R>> UpdateExt<R> for T {
    fn update_installer(&self) -> &Installer<R> {
        self.state::<Installer<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("vibo-update")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let installer = Installer { handle: _api.register_android_plugin(PLUGIN_IDENTIFIER, "UpdatePlugin")? };
            #[cfg(not(target_os = "android"))]
            let installer = Installer::<R> { _marker: std::marker::PhantomData };
            app.manage(installer);
            Ok(())
        })
        .build()
}
