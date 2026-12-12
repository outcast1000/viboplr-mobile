use serde::Serialize;

#[derive(Serialize)]
struct CoreInfo {
    version: &'static str,
    os: &'static str,
    arch: &'static str,
}

/// Milestone 1 smoke check: the webview can reach the Rust core.
#[tauri::command]
fn core_info() -> CoreInfo {
    CoreInfo {
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Routes `log` to logcat on Android and stdout on desktop.
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![core_info])
        .run(tauri::generate_context!())
        .unwrap_or_else(|e| {
            log::error!("Vibo failed to start: {e}");
            panic!("error while running Vibo: {e}");
        });
}
