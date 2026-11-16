"""Package local app with installed dependencies; Node 24 remains a prerequisite."""
from pathlib import Path
import importlib.util
import zipfile
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("html_package",ROOT/"tools/package.py")
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
module.package();module.package(True)
if not (ROOT/"node_modules/@modelcontextprotocol/server/package.json").exists():
    raise SystemExit("Run npm ci --ignore-scripts before packaging")
output=ROOT/"dist";output.mkdir(exist_ok=True)
common=["index.html","package.json","package-lock.json","Start-TurboUI.cmd","docs/turboux-guide.md","src","server","skills","assets","adapters","node_modules"]
for private in (False,True):
    name="TurboUX-0.1.0-"+("private-SAMPLE" if private else "generic")+".zip"
    roots=common+(["local-examples/current-game"] if private else [])
    files=[]
    for entry in roots:
        path=ROOT/entry
        if path.exists():files.extend([path] if path.is_file() else [p for p in path.rglob("*") if p.is_file()])
    with zipfile.ZipFile(output/name,"w",zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(set(files)):
            relative=path.relative_to(ROOT)
            if any(part in (".git",".runtime","__pycache__") for part in relative.parts) or path.suffix in (".log",".pyc"):continue
            if "local-examples" in relative.parts and "references" in relative.parts:continue
            if path.is_symlink():raise ValueError("Package symlink refused: "+str(relative))
            archive.write(path,relative.as_posix())
    print(output/name)
