"""Write the standalone generic TurboUX entry point from local source files."""

import base64
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "src"
MODULES = ("command-catalog", "session-commands", "assets", "hierarchy", "layer-edit", "grid", "google-assets", "showcase", "input-schema", "input-domain", "spec", "model", "input", "package-data", "material", "motion", "showcase-render", "presentation", "view", "name-dialog", "guide", "preset", "registry", "layout", "context", "authoring-domain", "model-edit", "svg-interchange", "interchange", "handoff", "project-read", "commands", "editor", "devices", "geometry", "grid-view", "artboard", "scene-review", "routing", "element-browser", "showcase-ui", "flow", "builder", "shared-assets", "skill", "service-choosers", "service-ui", "asset-library", "shell-icons", "shell", "workspaces", "session-bridge", "main")
IMPORT = re.compile(r"^import \{([^}]+)\} from '\./([a-z-]+)\.js';[ \t]*$", re.M)
EXPORT = re.compile(r"^export (?:async )?(?:function|const) ([A-Za-z_]\w*)", re.M)
LIVE = re.compile(r"^live-[a-z-]+$")


def read(path):
    return path.read_text(encoding="utf-8")


def live_modules():
    """Every src/live-*.js file, sorted so that each module comes after the live modules it imports."""
    names = sorted(path.stem for path in SOURCE.glob("live-*.js") if LIVE.match(path.stem))
    imports = {name: {dep for _, dep in IMPORT.findall(read(SOURCE / f"{name}.js"))} & set(names) for name in names}
    ordered, done = [], set()
    while len(ordered) < len(names):
        ready = [name for name in names if name not in done and imports[name] <= done]
        if not ready:
            raise ValueError("Live modules import each other in a cycle")
        ordered += ready
        done.update(ready)
    return ordered


def module_order():
    """The fixed modules, with the live modules just before main: they use shared helpers only."""
    modules = list(MODULES)
    index = modules.index("main")
    return modules[:index] + live_modules() + modules[index:]


def bundle_script():
    sections = ["(() => {", "'use strict';", "const modules = Object.create(null);", "try {"]
    available = set()
    for module in module_order():
        source = read(SOURCE / f"{module}.js")
        for _, dependency in IMPORT.findall(source):
            if dependency not in available:
                raise ValueError(f"{module} has an unavailable import: {dependency}")
        names = EXPORT.findall(source)
        source = IMPORT.sub(lambda match: f"const {{{match[1]}}} = modules[{json.dumps(match[2])}];", source)
        source = re.sub(r"^export (?=(?:async )?(?:function|const) )", "", source, flags=re.M)
        if re.search(r"^(?:import|export)\b|import\.meta", source, re.M):
            raise ValueError(f"{module} uses module syntax unsupported by the standalone packager")
        sections += [
            f"modules[{json.dumps(module)}] = (() => {{",
            source.rstrip(),
            "return {" + ", ".join(names) + "};",
            "})();",
        ]
        available.add(module)
    sections += [
        "} catch (error) {",
        "  document.getElementById('status').textContent = 'TurboUX could not start. ' + error.message;",
        "  document.getElementById('status').dataset.state = 'error';",
        "  console.error(error); const failure=document.createElement('pre'); failure.className='startup-failure'; failure.textContent='TurboUX could not start. '+error.message; document.body.append(failure);",
        "}",
        "})();",
    ]
    script = read(ROOT / "assets/vendor/three-0.187.0.js") + "\n" + read(ROOT / "assets/vendor/react-assets.js") + "\n" + "\n".join(sections)
    if "</script" in script.lower():
        raise ValueError("An executable source contains a closing script tag")
    return script


def package_data():
    guide = json.loads(read(SOURCE / "guide-catalog.json"))
    texts = {}
    for _, entries in guide:
        for _, _, path, *_ in entries:
            relative = Path(path)
            if relative.parts[0] not in {"README.md", "docs", "skills", "examples"} or ".." in relative.parts:
                raise ValueError(f"Guide path is outside the generic package: {path}")
            texts[path] = read(ROOT / relative)
    image = "assets/pause-reference.svg"
    encoded = base64.b64encode((ROOT / image).read_bytes()).decode("ascii")
    payload = {"guide": guide, "text": texts, "images": {image: "data:image/svg+xml;base64," + encoded}}
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def package():
    script = bundle_script()
    style = read(SOURCE / "styles.css").rstrip()
    if "</style" in style.lower():
        raise ValueError("The stylesheet contains a closing style tag")
    values = {
        "STYLES": style.replace("@@NOTO_FONT@@", base64.b64encode((ROOT / "assets/fonts/NotoSans.ttf").read_bytes()).decode()),
        "PACKAGE_DATA": package_data(),
        "RUNTIME": script,
        "SCRIPT_HASH": base64.b64encode(hashlib.sha256(script.encode("utf-8")).digest()).decode("ascii"),
    }
    template = read(SOURCE / "index.template.html")
    for name in values:
        if template.count(f"@@{name}@@") != 1:
            raise ValueError(f"Expected one template marker for {name}")
    output = re.sub(r"@@([A-Z_]+)@@", lambda match: values[match[1]], template)
    destination_path = ROOT / "index.html"
    with destination_path.open("w", encoding="utf-8", newline="\n") as destination:
        destination.write(output)


if __name__ == "__main__":
    import sys
    if len(sys.argv) != 1:
        raise SystemExit("One generic application is produced. Import project archives in that application.")
    package()

