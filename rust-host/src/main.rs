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
    let root = std::env::var_os("TURBOUI_APP_ROOT")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap());
    let data = std::env::var_os("TURBOUI_DATA_ROOT")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| root.join(".runtime-rust-preview"));
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let cwd = std::env::current_dir().unwrap_or_else(|_| root.clone());
    let (live, host, port_arg) = match turboui_host::live::parse_args(&argv, &cwd) {
        Ok(parsed) => parsed,
        Err(error) => {
            eprintln!("TurboUX could not start: {error}");
            std::process::exit(2);
        }
    };
    let port = port_arg.unwrap_or_else(|| {
        std::env::var("TURBOUI_PORT")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(4318)
    });
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("TurboUX could not start: {error}");
            std::process::exit(1);
        }
    };
    let options = turboui_host::http::ServeOptions { host, live };
    let result = runtime.block_on(turboui_host::http::serve_with(root, data, port, options, None));
    // A tool thread of a stopped job ends at its next output line; do not wait longer for it.
    runtime.shutdown_timeout(std::time::Duration::from_secs(5));
    if let Err(error) = result {
        eprintln!("TurboUX could not start: {error}");
        std::process::exit(1);
    }
}
