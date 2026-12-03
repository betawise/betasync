#!/usr/bin/env python3
"""Independently compare logical RAM ZIPs, allowing one new empty disposable test file."""
import argparse
import json
from pathlib import Path
import zipfile
p=argparse.ArgumentParser(description=__doc__);p.add_argument('before',type=Path);p.add_argument('after',type=Path);p.add_argument('--scratch-index',type=int,required=True);args=p.parse_args()
def load(path):
 with zipfile.ZipFile(path) as z:
  assert z.testzip() is None,'ZIP CRC failure'
  manifest=json.loads(z.read('manifest.json'))
  assert manifest['format']=='betasync-backup' and manifest['kind']=='ram' and manifest['version']==1
  records={}
  for item in manifest['files']:
   key=(item['appletId'],item['file']['index']);assert key not in records,'Duplicate file identity'
   records[key]=(item['file'],z.read(item['path']))
  return manifest,records
before,old=load(args.before);after,new=load(args.after)
assert before['sourceInventory']==after['sourceInventory'],'Installed applet inventory changed'
assert set(new)-set(old)=={(0xa000,args.scratch_index)},'Unexpected added/missing file identities'
assert not(set(old)-set(new)),'An original file is missing'
for key,(metadata,data) in old.items():
 assert new[key][0]==metadata,f'Existing metadata changed: {key}'
 assert new[key][1]==data,f'Existing content changed: {key}'
metadata,data=new[0xa000,args.scratch_index]
assert not data and metadata['length']==0 and metadata['tag']==255 and metadata['slot'] is None and metadata['name'].startswith('BS Test'),'Scratch file is not empty/unbound'
print(f'PASS {len(old)} original files across {len({key[0] for key in old})} applet namespaces: exact bytes/public metadata unchanged')
print(f'PASS scratch #{args.scratch_index}: empty, unbound, {metadata["name"]}; inventory and both ZIP CRCs valid')
