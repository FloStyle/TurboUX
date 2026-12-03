"""Refuse tracked files that must not reach a public repository.

Run from a checkout: python tools/check-public-tree.py
It scans every tracked file (or every file when Git has no index yet) for
credential shapes, personal Windows paths and private folders. A pass is not
privacy approval: review the content as well.
"""
from pathlib import Path
import re
import subprocess
import sys

import private_markers

ROOT = Path(__file__).resolve().parents[1]
SECRET = re.compile(
    rb'(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}'
    rb'|-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----'
    rb'|(?i:https?)://[^\s/<>"]+:[^\s/<>"]+@)'
)
PERSONAL = re.compile(rb'[A-Za-z]:[\\/]+Users[\\/]+(?!<)[^\\/\s%]+', re.I)
EMAIL = re.compile(rb'[A-Za-z0-9._%+-]+@(?:gmail|outlook|hotmail|yahoo)\.[a-z]+', re.I)
FORBIDDEN_PARTS = {'node_modules', '.runtime', 'target', '.local', '.agent', 'release'}
FORBIDDEN_NAMES = {'access.key', '.env', 'private-markers.local.json'}
ALLOWED_IN_LOCAL_EXAMPLES = {'local-examples/.gitignore'}
MAX_BYTES = 8 * 1024 * 1024


def tracked():
    out = subprocess.run(['git', '-C', str(ROOT), 'ls-files', '-z'], capture_output=True, check=True).stdout
    return [p for p in out.decode('utf8').split('\0') if p]


def main():
    files = tracked()
    if not files:
        print('No tracked files: stage the candidate first (git add -A).')
        return 1
    markers = private_markers.markers()
    problems = []
    for rel in files:
        parts = set(Path(rel).parts)
        if parts & FORBIDDEN_PARTS or Path(rel).name in FORBIDDEN_NAMES:
            problems.append(f'{rel}: forbidden path')
            continue
        if rel.startswith('local-examples/') and rel not in ALLOWED_IN_LOCAL_EXAMPLES:
            problems.append(f'{rel}: private project folder')
            continue
        path = ROOT / rel
        if not path.is_file():
            continue
        data = path.read_bytes()
        if len(data) > MAX_BYTES:
            problems.append(f'{rel}: larger than {MAX_BYTES} bytes')
        for name, pattern in (('credential shape', SECRET), ('personal path', PERSONAL), ('personal email', EMAIL)):
            if pattern.search(data):
                problems.append(f'{rel}: {name}')
        for marker in markers:
            if marker in data and rel != 'tools/private_markers.py':
                problems.append(f'{rel}: private marker {marker.decode()!r}')
    for line in problems:
        print(line)
    print(f'{len(files)} tracked files, {len(problems)} problems')
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
