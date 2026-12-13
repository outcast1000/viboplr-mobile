//! Native menus: a long press (or a row's More button) opens an Android
//! bottom sheet, never a menu drawn in the webview (CLAUDE.md, rules carried
//! over from the desktop). The core shows one and waits for the choice.
//!
//! Called from the Rust core only, from a blocking thread: [`Menu::show`]
//! returns once the user picks an item or dismisses the sheet.

use serde::{Deserialize, Serialize};
use tauri::{plugin::TauriPlugin, Manager, Runtime};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.alex.viboplr.menu";

/// One row of the sheet.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuItem {
    /// What the caller gets back when this row is picked.
    pub id: String,
    pub label: String,
    /// Shown greyed and not pickable.
    #[serde(default)]
    pub disabled: bool,
}

/// The sheet: a header (usually the track and its artist) over the items.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuSpec {
    pub title: String,
    pub subtitle: Option<String>,
    pub items: Vec<MenuItem>,
}

#[derive(Deserialize)]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
struct Reply {
    id: Option<String>,
}

pub struct Menu<R: Runtime> {
    #[cfg(target_os = "android")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "android"))]
    _marker: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Menu<R> {
    /// Show the sheet; the picked item's id, or `None` when it was dismissed.
    pub fn show(&self, spec: &MenuSpec) -> Result<Option<String>, String> {
        #[cfg(target_os = "android")]
        {
            let reply: Reply = self
                .handle
                .run_mobile_plugin("show", spec)
                .map_err(|e| format!("could not show the menu: {e}"))?;
            Ok(reply.id)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = spec;
            Err("menus need Android".into())
        }
    }
}

/// `app.menu_sheet()` from anywhere that holds the app handle.
pub trait MenuExt<R: Runtime> {
    fn menu_sheet(&self) -> &Menu<R>;
}

impl<R: Runtime, T: Manager<R>> MenuExt<R> for T {
    fn menu_sheet(&self) -> &Menu<R> {
        self.state::<Menu<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("vibo-menu")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let menu = Menu { handle: _api.register_android_plugin(PLUGIN_IDENTIFIER, "MenuPlugin")? };
            #[cfg(not(target_os = "android"))]
            let menu = Menu::<R> { _marker: std::marker::PhantomData };
            app.manage(menu);
            Ok(())
        })
        .build()
}
