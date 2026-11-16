"""Verify the sole archive, extracted application and private-data exclusion."""
from pathlib import Path
import zipfile, json, hashlib, argparse
root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--release-root', type=Path, default=root / 'release')
release = parser.parse_args().release_root.resolve()
path = release / 'TurboUX.zip'
assert list(release.glob('*.zip')) == [path], 'Only one current application ZIP is allowed'
with zipfile.ZipFile(path) as archive:
    names = archive.namelist()
    manifest = json.loads(archive.read('manifest.json'))
    assert len(names) == len(set(names))
    assert set(names) == {'manifest.json', *(entry['path'] for entry in manifest)}
    assert {'TurboUX.exe', 'app/index.html', 'Start TurboUX.cmd'} <= set(names)
    for name in names:
        assert not Path(name).is_absolute() and '..' not in Path(name).parts
        assert not any(part in {'local-examples', '.runtime', 'node_modules', 'access.key'} for part in Path(name).parts)
        data = archive.read(name)
        assert data == (release / 'TurboUX' / name).read_bytes(), name
        assert not any(marker in data for marker in [b'SAMPLE', b'current-game', b'SAMPLE_Main']), name
    for entry in manifest:
        assert hashlib.sha256(archive.read(entry['path'])).hexdigest() == entry['sha256'], entry['path']
report = {'package': str(path), 'files': len(names), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
          'oneApplication': True, 'extractedFilesIdentical': True, 'privateDataExcluded': True, 'manifestHashesValid': True}
destination = root / '.runtime/turboux-evidence/package-result.json'
destination.parent.mkdir(parents=True, exist_ok=True)
destination.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report, indent=2))
