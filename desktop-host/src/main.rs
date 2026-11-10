#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::{path::PathBuf, time::Duration};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
fn root() -> PathBuf {
    std::env::var_os("TURBOUI_APP_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::current_exe()
                .unwrap()
                .parent()
                .unwrap()
                .join("app")
        })
}
fn main() {
    if let Some(result) = turboui_host::migrate::cli() {
        match result {
            Ok(report) => println!("{report}"),
            Err(error) => {
                eprintln!("Migration refused: {error}");
                std::process::exit(1);
            }
        }
        return;
    }
    if std::env::args().any(|arg| arg == "--web") {
        let root = root();
        let data = std::env::var_os("TURBOUI_DATA_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                PathBuf::from(
                    std::env::var_os("APPDATA")
                        .expect("APPDATA unavailable; set TURBOUI_DATA_ROOT"),
                )
                .join("com.flostyle.turboui/library")
            });
        let port = std::env::var("TURBOUI_PORT")
            .ok()
            .and_then(|p| p.parse().ok())
            .unwrap_or(4318);
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        if let Err(error) = runtime.block_on(turboui_host::http::serve(root, data, port)) {
            eprintln!("TurboUI startup failed: {error}");
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .setup(|app| {
            let root = root();
            if !root.join("index.html").exists() {
                return Err(
                    "Application assets are missing. Keep the app directory beside TurboUI.".into(),
                );
            }
            let private = root.join("local-examples/current-game/index.html").exists();
            let data = std::env::var_os("TURBOUI_DATA_ROOT")
                .map(PathBuf::from)
                .unwrap_or(app.path().app_data_dir()?.join("library"));
            let port = std::env::var("TURBOUI_PORT")
                .ok()
                .and_then(|p| p.parse().ok())
                .unwrap_or(4318);
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let runtime = tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                    .unwrap();
                if let Err(error) =
                    runtime.block_on(turboui_host::http::serve_ready(root, data, port, Some(tx)))
                {
                    eprintln!("TurboUI backend failed: {error}");
                }
            });
            let origin = rx.recv_timeout(Duration::from_secs(15))?;
            let target = if private {
                format!("{origin}/local-examples/current-game/index.html")
            } else {
                origin.clone()
            };
            let allowed = origin.clone();
            WebviewWindowBuilder::new(app, "workspace", WebviewUrl::External(target.parse()?))
                .title("TurboUI")
                .inner_size(1440.0, 900.0)
                .min_inner_size(900.0, 650.0)
                .theme(Some(tauri::Theme::Dark))
                .on_navigation(move |url| url.origin().ascii_serialization() == allowed)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("TurboUI desktop could not start");
}
