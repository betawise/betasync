#!/usr/bin/env python3
"""Read-only verification that only the characterized empty scratch document was removed."""
import argparse
import json
from pathlib import Path
import zipfile
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('before',type=Path,help='Verified RAM ZIP containing the empty scratch file')
p.add_argument('after',type=Path,help='Fresh RAM ZIP after on-device deletion')
a=p.parse_args()
def load(path):
 with zipfile.ZipFile(path) as z:
  if z.testzip() is not None:raise SystemExit('FAIL ZIP CRC')
  m=json.loads(z.read('manifest.json'))
  if (m.get('format'),m.get('version'),m.get('kind'))!=('betasync-backup',1,'ram'):raise SystemExit('FAIL unsupported backup')
  files={}
  for item in m['files']:
   key=(item['appletId'],item['file']['index'])
   if key in files:raise SystemExit('FAIL duplicate file identity')
   files[key]=(item['file'],z.read(item['path']))
  return m,files
before,old=load(a.before);after,new=load(a.after)
key=(0xa000,9);scratch=old.get(key)
if not scratch or scratch[0]['name']!='BS Test Renamed' or scratch[0]['length']!=0 or scratch[0]['tag']!=255 or scratch[1]:
 raise SystemExit('FAIL baseline is not the characterized empty unbound scratch file')
if set(new)!=set(old)-{key}:raise SystemExit('FAIL scratch remains or another file identity changed')
if before['sourceInventory']!=after['sourceInventory']:raise SystemExit('FAIL installed applet inventory changed')
selection_changes=[]
for identity,(metadata,data) in old.items():
 if identity==key:continue
 actual,content=new[identity]
 if content!=data:raise SystemExit(f'FAIL original file bytes changed: {identity}')
 expected=dict(metadata);observed=dict(actual)
 if expected['flags']!=observed['flags']:
  if (expected['flags']^observed['flags'])!=2:raise SystemExit(f'FAIL file flags changed: {identity}')
  selection_changes.append(identity);expected['flags']&=~2;observed['flags']&=~2
 if observed!=expected:raise SystemExit(f'FAIL original file metadata changed: {identity}')
print(f'PASS scratch #9 removed; all {len(new)} original files retain exact bytes')
if selection_changes:print('Public metadata unchanged except native current-selection flag:',selection_changes)
else:print('PASS all original public metadata unchanged')
print('PASS applet inventory unchanged; both ZIP CRCs valid')
