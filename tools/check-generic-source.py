"""Build a generic entry from a fresh staging tree with no private project folder."""
from pathlib import Path
import hashlib
import json
import private_markers
import shutil
import subprocess
import sys
import time

root = Path(__file__).resolve().parents[1]
stage = root / '.runtime' / ('generic-source-check-' + str(time.time_ns()))
stage.mkdir(parents=True)
for name in ['src', 'assets', 'docs', 'skills', 'examples']:
    shutil.copytree(root / name, stage / name)
shutil.copy2(root / 'README.md', stage / 'README.md')
(stage / 'tools').mkdir()
shutil.copy2(root / 'tools/package.py', stage / 'tools/package.py')
assert not (stage / 'local-examples').exists()
subprocess.run([sys.executable, '-X', 'utf8', str(stage / 'tools/package.py')], cwd=stage, check=True)
generated = (stage / 'index.html').read_bytes()
assert generated == (root / 'index.html').read_bytes(), 'Generic build differs without private directory'
assert not any(marker in generated for marker in private_markers.markers())
report = {'privateDirectoryPresent': False, 'sameGenericOutput': True, 'sha256': hashlib.sha256(generated).hexdigest()}
(root / '.runtime/ux-review/generic-source-result.json').write_text(json.dumps(report, indent=2), encoding='utf8')
print(json.dumps(report, indent=2))
