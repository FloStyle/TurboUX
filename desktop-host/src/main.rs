#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
use std::{path::PathBuf, time::Duration};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
fn root() -> PathBuf {
    std::env::var_os("TURBOUI_APP_ROOT").map(PathBuf::from).unwrap_or_else(|| {
        std::env::current_exe().unwrap().parent().unwrap().join("app")
    })
}
fn write_failure(message: &str) -> Option<PathBuf> {
    let mut folders = Vec::new();
    if let Some(path) = std::env::var_os("LOCALAPPDATA") { folders.push(PathBuf::from(path).join("TurboUX/logs")); }
    folders.push(std::env::temp_dir().join("TurboUX/logs"));
    if let Ok(exe) = std::env::current_exe() { if let Some(parent) = exe.parent() { folders.push(parent.join("logs")); } }
    for folder in folders {
        if std::fs::create_dir_all(&folder).is_err() { continue; }
        let path = folder.join(format!("startup-{}.log", std::process::id()));
        if std::fs::write(&path, message).is_ok() { return Some(path); }
    }
    None
}
/// The start options of the host from the command line (`--project`, `--host`, `--port`,
/// `--worker`, `--no-demo`); `--web` is the mode flag of this shell.
fn host_options() -> Result<(turboui_host::http::ServeOptions, Option<u16>), String> {
    let argv: Vec<String> = std::env::args().skip(1).filter(|a| a != "--web").collect();
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    let (live, host, port) = turboui_host::live::parse_args(&argv, &cwd)?;
    Ok((turboui_host::http::ServeOptions { host, live }, port))
}
fn main() {
    if let Some(result) = turboui_host::migrate::cli() {
        match result { Ok(report) => println!("{report}"), Err(error) => { eprintln!("Migration refused: {error}"); std::process::exit(1); } }
        return;
    }
    if std::env::args().any(|arg| arg == "--web") {
        let data = std::env::var_os("TURBOUI_DATA_ROOT").map(PathBuf::from).unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("APPDATA").expect("APPDATA unavailable; set TURBOUI_DATA_ROOT")).join("com.flostyle.turboui/library")
        });
        let (options, port_arg) = match host_options() {
            Ok(parsed) => parsed,
            Err(error) => { eprintln!("TurboUX startup failed: {error}"); std::process::exit(2); }
        };
        let port = port_arg.or_else(|| std::env::var("TURBOUI_PORT").ok().and_then(|p| p.parse().ok())).unwrap_or(4318);
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        let result = runtime.block_on(turboui_host::http::serve_with(root(), data, port, options, None));
        // A tool thread of a stopped job ends at its next output line; do not wait longer for it.
        runtime.shutdown_timeout(Duration::from_secs(5));
        if let Err(error) = result {
            write_failure(&error); eprintln!("TurboUX startup failed: {error}"); std::process::exit(1);
        }
        return;
    }
    let result = tauri::Builder::default().setup(|app| {
        let root = root();
        let data = std::env::var_os("TURBOUI_DATA_ROOT").map(PathBuf::from).unwrap_or(app.path().app_data_dir()?.join("library"));
        let hidden = std::env::var("TURBOUX_START_HIDDEN").as_deref() == Ok("1");
        let parsed = host_options();
        let startup = if !root.join("index.html").is_file() {
            Err("Application assets are missing. Keep the app directory beside TurboUX.exe, or extract the complete ZIP again.".to_string())
        } else if let Err(error) = &parsed {
            Err(format!("The command line is not valid: {error}"))
        } else {
            let (options, port_arg) = parsed.unwrap_or_default();
            let port = port_arg.or_else(|| std::env::var("TURBOUI_PORT").ok().and_then(|p| p.parse().ok())).unwrap_or(0);
            let (tx, rx) = std::sync::mpsc::channel();
            let (failure_tx, failure_rx) = std::sync::mpsc::channel();
            let app_root = root.clone(); let data_root = data.clone();
            std::thread::spawn(move || {
                let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build();
                match runtime {
                    Ok(runtime) => if let Err(error) = runtime.block_on(turboui_host::http::serve_with(app_root, data_root, port, options, Some(tx))) { let _ = failure_tx.send(error); },
                    Err(error) => { let _ = failure_tx.send(error.to_string()); }
                }
            });
            match rx.recv_timeout(Duration::from_secs(15)) {
                Ok(origin) => Ok(origin),
                Err(_) => Err(failure_rx.recv_timeout(Duration::from_secs(1)).unwrap_or_else(|_| "The local service did not finish starting within 15 seconds.".into()))
            }
        };
        match startup {
            Ok(origin) => {
                let allowed = origin.clone();
                WebviewWindowBuilder::new(app, "workspace", WebviewUrl::External(origin.parse()?))
                    .title("TurboUX").inner_size(1440.0, 900.0).min_inner_size(900.0, 650.0)
                    .visible(!hidden).focused(!hidden).theme(Some(tauri::Theme::Dark))
                    .on_navigation(move |url| url.origin().ascii_serialization() == allowed).build()?;
            }
            Err(error) => {
                let detail = format!("{}\n\nProject library: {}\nApplication files: {}", error, data.display(), root.display());
                let log = write_failure(&detail).map(|p| p.display().to_string()).unwrap_or_else(|| "Startup log could not be written.".into());
                eprintln!("TurboUX could not start: {detail}\nLog: {log}");
                let script = format!("window.addEventListener('DOMContentLoaded',()=>{{document.getElementById('reason').textContent={};document.getElementById('log').textContent={};}});", serde_json::to_string(&detail)?, serde_json::to_string(&log)?);
                WebviewWindowBuilder::new(app, "startup-error", WebviewUrl::App("startup-error.html".into()))
                    .title("TurboUX — startup needs attention").inner_size(720.0, 520.0).visible(!hidden).focused(!hidden)
                    .initialization_script(script).on_navigation(|url| url.scheme()=="tauri" || (url.scheme()=="http" && url.host_str()==Some("tauri.localhost"))).build()?;
            }
        }
        Ok(())
    }).run(tauri::generate_context!());
    if let Err(error) = result {
        let message=format!("TurboUX desktop could not start: {error}. Verify that Microsoft Edge WebView2 Runtime is installed. Your saved projects were not replaced.");
        write_failure(&message); eprintln!("{message}"); std::process::exit(1);
    }
}
