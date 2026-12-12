// Desktop dev entry point only (handy for running the UI on Windows).
// The Android app starts from `run` through the mobile entry point in lib.rs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    viboplr_mobile_lib::run()
}
