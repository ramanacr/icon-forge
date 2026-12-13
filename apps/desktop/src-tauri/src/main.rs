// The desktop shell shows the same editor build as the web app (dist/web/browser), embedded in the binary.
// It registers no commands and no plugins, so the page has no access to the file system or the OS beyond
// what a browser page has; see docs/adr/ADR-036-desktop-shell.md.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("IconForge could not start its window");
}
