from pathlib import Path
import zipfile,json,re,hashlib
root=Path.cwd();reports=[]
for flavor in ['generic','private-SAMPLE']:
 path=root/'dist'/('TurboUX-0.1.0-rust-preview-'+flavor+'.zip')
 with zipfile.ZipFile(path) as z:
  names=z.namelist();manifest=json.loads(z.read('manifest.json'));assert len(names)==len(set(names));assert set(names)=={'manifest.json',*(e['path'] for e in manifest)}
  assert all(not Path(n).is_absolute() and '..' not in Path(n).parts for n in names)
  for e in manifest:assert hashlib.sha256(z.read(e['path'])).hexdigest()==e['sha256'],e['path']
  assert not any('local-examples/' in n and '/references/' in n for n in names)
  if flavor=='generic':
   assert not any('local-examples/' in n for n in names)
   hits=[n for n in names if b'SAMPLE' in z.read(n) or b'current-game' in z.read(n) or b'SAMPLE_Main' in z.read(n)]
   assert not hits,hits
   dest=root/'.runtime/package-generic';dest.mkdir(exist_ok=True);z.extractall(dest)
  reports.append({'flavor':flavor,'files':len(names),'bytes':path.stat().st_size,'sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'privateReferencesExcluded':True,'manifestHashesValid':True})
(root/'.runtime/turboux-evidence/package-result.json').write_text(json.dumps(reports,indent=2),encoding='utf-8');print(json.dumps(reports,indent=2))
