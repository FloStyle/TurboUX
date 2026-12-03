"""Load private-name markers that must never appear in generic output.

Public source keeps only generic markers. Maintainers can add private project
names in the ignored file tools/private-markers.local.json, as a JSON list of
strings.
"""
from pathlib import Path
import json

GENERIC = [b'current-game']
LOCAL = Path(__file__).resolve().with_name('private-markers.local.json')


def markers():
    extra = json.loads(LOCAL.read_text(encoding='utf8')) if LOCAL.exists() else []
    return GENERIC + [value.encode('utf8') for value in extra]
