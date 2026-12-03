#!/usr/bin/env python3
"""Compare every image in a BetaSync ROM ZIP with independent applet-ID references."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('archive',type=Path)
p.add_argument('--references',type=Path,default=Path('/tmp/applets'))
a=p.parse_args()
references={}
for path in sorted(a.references.iterdir()):
 if not path.is_file() or path.suffix.lower()!='.os3kapp':continue
 b=path.read_bytes()
 if len(b)<132 or b[:4]!=bytes.fromhex('c0ffeead') or int.from_bytes(b[4:8],'big')!=len(b):raise SystemExit(f'FAIL invalid reference: {path.name}')
 identity=int.from_bytes(b[20:22],'big')
 if identity in references:raise SystemExit(f'FAIL duplicate reference ID: {identity:04x}')
 references[identity]=(path,b)
if not references:raise SystemExit('FAIL no reference images')
failures=[];matched=set()
with zipfile.ZipFile(a.archive) as archive:
 if archive.testzip() is not None:raise SystemExit('FAIL ZIP CRC')
 names=archive.namelist()
 if len(set(names))!=len(names):raise SystemExit('FAIL duplicate ZIP paths')
 manifest=json.loads(archive.read('manifest.json'))
 if manifest.get('format')!='betasync-backup' or manifest.get('version')!=1 or manifest.get('kind')!='rom':raise SystemExit('FAIL not a BetaSync ROM archive')
 for item in manifest['files']:
  identity=item['appletId'];path=item['path']
  if identity==0 or path.endswith('.os3kos'):raise SystemExit('FAIL System image included in ROM archive')
  b=archive.read(path)
  if len(b)<132 or int.from_bytes(b[20:22],'big')!=identity or len(b)!=item['size']:raise SystemExit('FAIL archived image metadata mismatch')
  if identity not in references:
   failures.append(f'{identity:04x}: no independent reference');continue
  reference,expected=references[identity];matched.add(identity)
  if b!=expected:
   offset=next((i for i,(x,y) in enumerate(zip(b,expected)) if x!=y),min(len(b),len(expected)))
   failures.append(f'{identity:04x}: mismatch against {reference.name}; lengths {len(b)}/{len(expected)}, first difference 0x{offset:x}')
  else:print(f'PASS {identity:04x} {reference.name}: {len(b)} exact bytes; SHA-256 {hashlib.sha256(b).hexdigest()}')
 expected_names={'manifest.json',*(item['path'] for item in manifest['files'])}
 if set(names)!=expected_names:raise SystemExit('FAIL unlisted or missing archive entries')
 for identity in references.keys()-matched:failures.append(f'{identity:04x}: reference image missing from archive')
 if failures:raise SystemExit('FAIL\n'+'\n'.join(failures))
 print(f'PASS all {len(matched)} applets matched independent references; ZIP CRC/directory valid; System excluded')
