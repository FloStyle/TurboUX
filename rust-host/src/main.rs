#[tokio::main]
async fn main() {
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
    let root = std::env::var_os("TURBOUI_APP_ROOT")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap());
    let data = std::env::var_os("TURBOUI_DATA_ROOT")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| root.join(".runtime-rust-preview"));
    let port = std::env::var("TURBOUI_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(4318);
    if let Err(error) = turboui_host::http::serve(root, data, port).await {
        eprintln!("TurboUX could not start: {error}");
        std::process::exit(1);
    }
}
