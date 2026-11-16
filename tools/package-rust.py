"""Package the explicitly built Rust preview, without Node or user data."""
from pathlib import Path
import hashlib
import json
import zipfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "dist"
OUT.mkdir(exist_ok=True)
binary = ROOT / "desktop-host/target/debug/turboui-desktop.exe"
if not binary.is_file():
    raise SystemExit("Build desktop-host first; this packager does not run builds.")
for private in (False, True):
    entries = [(binary, "TurboUX.exe"), (ROOT / "docs/turboux-guide.md", "README.md")]
    for name in ["index.html", "assets", "skills"] + (["local-examples/current-game"] if private else []):
        source = ROOT / name
        for file in ([source] if source.is_file() else source.rglob("*")):
            if ("local-examples" in file.relative_to(ROOT).parts and "references" in file.relative_to(ROOT).parts) or file.name in {"palette-inventory.json","palette-glass-evidence.md"}:
                continue
            if not file.is_file():
                continue
            if file.is_symlink():
                raise ValueError("Symlink refused: " + str(file))
            entries.append((file, "app/" + file.relative_to(ROOT).as_posix()))
    for file in (ROOT / "adapters/figma").iterdir():
        if file.is_file() and not file.is_symlink():
            entries.append((file, "adapters/figma/" + file.name))
    target = OUT / ("TurboUX-0.1.0-rust-preview-" + ("private-SAMPLE" if private else "generic") + ".zip")
    manifest = []
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for source, name in entries:
            archive.write(source, name)
            manifest.append({"path": name, "sha256": hashlib.sha256(source.read_bytes()).hexdigest()})
        archive.writestr("manifest.json", json.dumps(manifest, indent=2))
    print(target)
