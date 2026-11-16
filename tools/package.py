"""Write the standalone generic TurboUX entry point from local source files."""

import argparse
import base64
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "src"
MODULES = ("command-catalog", "session-commands", "assets", "hierarchy", "layer-edit", "grid", "google-assets", "showcase", "input-schema", "input-domain", "spec", "model", "input", "package-data", "material", "motion", "showcase-render", "presentation", "view", "guide", "preset", "registry", "layout", "context", "authoring-domain", "model-edit", "interchange", "handoff", "project-read", "commands", "editor", "devices", "geometry", "grid-view", "artboard", "scene-review", "routing", "element-browser", "showcase-ui", "flow", "builder", "shared-assets", "skill", "service-ui", "asset-library", "shell-icons", "shell", "workspaces", "session-bridge", "main")
IMPORT = re.compile(r"^import \{([^}]+)\} from '\./([a-z-]+)\.js';[ \t]*$", re.M)
EXPORT = re.compile(r"^export (?:async )?(?:function|const) ([A-Za-z_]\w*)", re.M)


def read(path):
    return path.read_text(encoding="utf-8")


def bundle_script():
    sections = ["(() => {", "'use strict';", "const modules = Object.create(null);", "try {"]
    available = set()
    for module in MODULES:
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


def package_data(private_sample=False):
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
    if private_sample:
        flow = json.loads(read(ROOT / "local-examples/current-game/working-project.json")) if (ROOT / "local-examples/current-game/working-project.json").exists() else json.loads(read(ROOT / "local-examples/current-game/flow.json"))

        for screen in flow["screens"]:
            if screen["id"] == "pause":
                screen["evidence"]["note"] += " Archive caveat: Start to Home was marked assumed, not verified."
        payload["startup"] = flow
        payload["privateEntry"] = True
        payload["paletteEvidence"] = json.loads(read(ROOT / "local-examples/current-game/palette-summary.json"))
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def package(private_sample=False):
    script = bundle_script()
    style = read(SOURCE / "styles.css").rstrip()
    if "</style" in style.lower():
        raise ValueError("The stylesheet contains a closing style tag")
    values = {
        "STYLES": style.replace("@@NOTO_FONT@@", base64.b64encode((ROOT / "assets/fonts/NotoSans.ttf").read_bytes()).decode()),
        "PACKAGE_DATA": package_data(private_sample),
        "RUNTIME": script,
        "SCRIPT_HASH": base64.b64encode(hashlib.sha256(script.encode("utf-8")).digest()).decode("ascii"),
    }
    template = read(SOURCE / "index.template.html")
    for name in values:
        if template.count(f"@@{name}@@") != 1:
            raise ValueError(f"Expected one template marker for {name}")
    output = re.sub(r"@@([A-Z_]+)@@", lambda match: values[match[1]], template)
    destination_path = ROOT / ("local-examples/current-game/index.html" if private_sample else "index.html")
    if private_sample:
        output = output.replace("<title>TurboUX Workbench</title>", "<title>SAMPLE · TurboUX private workspace</title>")
    with destination_path.open("w", encoding="utf-8", newline="\n") as destination:
        destination.write(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-sample", action="store_true", help="Write the private SAMPLE entry beside its unchanged local captures")
    package(parser.parse_args().private_sample)

