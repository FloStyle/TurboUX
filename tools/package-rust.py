"""Package one explicitly built generic application; projects are external data."""
from pathlib import Path
import argparse
import hashlib
import json
import shutil
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--output", type=Path, help="Isolated review staging directory; default is the sole release directory")
OUT = parser.parse_args().output or ROOT / "release"
OUT = OUT.resolve()
if not OUT.is_relative_to(ROOT):
    raise SystemExit("Package output must stay inside the checkout.")
binary = ROOT / "desktop-host/target/debug/turboui-desktop.exe"
if not binary.is_file():
    raise SystemExit("Build desktop-host first; this packager does not run builds.")
entries = [(binary, "TurboUX.exe"), (ROOT / "docs/turboux-guide.md", "README.md")]
# The live features read at run time: the application files, the demo project of the first start
# (copied once into the data folder), and the page runtime scripts of the live page builds (the
# host also embeds a copy). The jobs that run in the host need no Node; the browser jobs need a
# worker (--worker) until the capture crate registers its tools.
for name in ["index.html", "assets", "skills", "examples/live-demo", "tux/runtime"]:
    source = ROOT / name
    if not source.exists():
        raise SystemExit("Missing application files: " + name)
    for file in ([source] if source.is_file() else sorted(source.rglob("*"))):
        if file.is_symlink():
            raise ValueError("Symlink refused: " + str(file))
        rel = file.relative_to(ROOT)
        # Service output of a development run is not part of the demo project.
        if name == "examples/live-demo" and (".turboux" in rel.parts or file.name.startswith(".git")):
            continue
        if name == "tux/runtime" and file.suffix != ".js":
            continue
        if file.is_file():
            entries.append((file, "app/" + rel.as_posix()))
for file in sorted((ROOT / "adapters/figma").iterdir()):
    if file.is_file() and not file.is_symlink() and file.name != "manifest.local.json":
        entries.append((file, "adapters/figma/" + file.name))
stage = ROOT / ".runtime" / ("release-stage-" + str(time.time_ns()))
stage.mkdir(parents=True)
for source, name in entries:
    target = stage / name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target)
(stage / "Start TurboUX.cmd").write_text('@echo off\nsetlocal\n"%~dp0TurboUX.exe" %*\n', encoding="utf-8")
manifest = [{"path": file.relative_to(stage).as_posix(), "sha256": hashlib.sha256(file.read_bytes()).hexdigest()}
            for file in sorted(stage.rglob("*")) if file.is_file()]
(stage / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
OUT.mkdir(parents=True, exist_ok=True)
# Retain previous output; never silently overwrite a running executable.
previous = [path for path in [OUT / "TurboUX", OUT / "TurboUX.zip"] if path.exists()]
if previous:
    archive = ROOT / ".runtime" / ("archived-release-" + str(time.time_ns()))
    archive.mkdir()
    (archive / "ARCHIVED.txt").write_text("Superseded release. Use release/TurboUX.zip. No user data was removed.\n")
    for path in previous:
        path.rename(archive / path.name)
stage.rename(OUT / "TurboUX")
with zipfile.ZipFile(OUT / "TurboUX.zip", "w", zipfile.ZIP_DEFLATED) as archive:
    for file in sorted((OUT / "TurboUX").rglob("*")):
        if file.is_file():
            archive.write(file, file.relative_to(OUT / "TurboUX").as_posix())
print(OUT / "TurboUX.zip")
