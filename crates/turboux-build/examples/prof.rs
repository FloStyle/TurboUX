//! Phase timings of a build on a project folder (manual tool): `cargo run --release --example prof -- <project>`.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]
use std::time::Instant;
fn main() {
    let p = std::env::args().nth(1).unwrap_or_default();
    let rt = turboux_build::Runtime::embedded();
    let Ok(proj) = turboux_build::load_project(std::path::Path::new(&p)) else {
        return;
    };
    let mut files = Vec::new();
    for d in ["modules", "styles", "embedded"] {
        for e in std::fs::read_dir(std::path::Path::new(&p).join(d))
            .into_iter()
            .flatten()
            .flatten()
        {
            files.push(format!("{d}/{}", e.file_name().to_string_lossy()));
        }
    }
    let t = Instant::now();
    for f in &files {
        let _ = std::fs::read(std::path::Path::new(&p).join(f));
    }
    eprintln!("plain read {} files {:?}", files.len(), t.elapsed());
    let t = Instant::now();
    for f in &files {
        let r = turboux_core::storage::ProjectPath::new(f).unwrap();
        let _ = proj.path(&r).map(std::fs::read);
    }
    eprintln!("resolved read {:?}", t.elapsed());
    for _ in 0..2 {
        let t = Instant::now();
        let x = turboux_build::build::assemble_project(&proj).map(|x| x.len());
        eprintln!("assemble {:?} {x:?}", t.elapsed());
    }
    mirror(&proj);
    for m in [turboux_build::Mode::Dev, turboux_build::Mode::Single] {
        let t = Instant::now();
        let o = turboux_build::BuildOptions::new(m, &rt);
        let b = turboux_build::build_html(&proj, &o).map(|b| b.html.len());
        eprintln!("{m:?} {:?} {b:?}", t.elapsed());
    }
}

/// Asset mirror timing (second phase of a dev build).
#[allow(dead_code)]
fn mirror(proj: &turboux_build::Project) {
    let out = std::env::temp_dir().join("rc2-prof-mirror");
    let _ = std::fs::remove_dir_all(&out);
    let t = Instant::now();
    let m = turboux_build::build::mirror_assets(proj, &out);
    eprintln!("mirror {:?} {m:?}", t.elapsed());
    let t = Instant::now();
    let m = turboux_build::build::mirror_assets(proj, &out);
    eprintln!("mirror again {:?} {m:?}", t.elapsed());
    let _ = std::fs::remove_dir_all(&out);
}
