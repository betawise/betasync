#!/usr/bin/env python3
"""Run reviewed original applet preference handlers in isolated disposable MAME RAM."""
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import sys
sys.dont_write_bytecode=True
here=Path(__file__).resolve().parent
module=importlib.util.spec_from_file_location('audit_builtin',here.parent/'rom/audit-builtin-settings.py')
audit=importlib.util.module_from_spec(module);module.loader.exec_module(audit)
specs=audit.audit()
workspace=here.parents[2]
expected={'os3kneorom.os3kos':'32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0',
          'smallos3kneorom.os3kos':'6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523'}
for name,digest in expected.items():
 assert hashlib.sha256((audit.FIXTURES/name).read_bytes()).hexdigest()==digest,'Unsupported ROM fixture'
cases=[]
for name,spec in specs.items():
 for setting,offset,choice,value in spec['cases']:
  for delta in [0,1]:
   cases.append(dict(path=str(audit.FIXTURES/(name+'.os3kapp')),handler=spec['handler'],
     callback=name=='beamer',id=setting,offset=offset,first=choice,choice=choice+delta,
     expected=(value if delta==0 else (2 if setting==0x8006 else 1-value))))
# JSON quoting is compatible with Lua strings here; no shell interpolation.
def lua(v):
 if isinstance(v,bool):return 'true' if v else 'false'
 if isinstance(v,str):return json.dumps(v)
 if isinstance(v,int):return str(v)
 if isinstance(v,list):return '{'+','.join(lua(x) for x in v)+'}'
 return '{'+','.join(k+'='+lua(x) for k,x in v.items())+'}'
with tempfile.TemporaryDirectory(prefix='betasync-builtin-settings-') as directory:
 root=Path(directory);roms=root/'roms/asneo';roms.mkdir(parents=True)
 for name in expected:(roms/name).symlink_to(audit.FIXTURES/name)
 script=root/'probe.lua';script.write_text('local SPEC='+lua(dict(cases=cases))+'\n'+(here/'builtin-settings-probe.lua').read_text())
 result=subprocess.run([str(workspace/'mame/neodiag'),'asneo','-rompath',str(root/'roms'),
   '-nvram_directory',str(root/'nvram'),'-cfg_directory',str(root/'cfg'),'-video','none',
   '-sound','none','-nothrottle','-autoboot_delay','0','-autoboot_script',str(script),
   '-seconds_to_run','20'],cwd=root,env={**os.environ,'SDL_VIDEODRIVER':'dummy'},
   stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=60)
 if result.returncode or f'PASS original built-in settings: {len(cases)} cases' not in result.stdout or 'FAIL built-in' in result.stdout:
  raise SystemExit('FAIL original built-in settings probe\n'+result.stdout[-2000:])
 print(f'PASS {len(cases)} original Beamer/KeyWords/classic+wireless preference handler cases')
 print('Both choices checked against independent expected RAM changes; temporary RAM/NVRAM/config removed; no screens or hardware')
