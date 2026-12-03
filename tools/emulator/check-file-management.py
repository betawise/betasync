#!/usr/bin/env python3
"""Isolated original Neo metadata/creation helpers and tombstone scan; no physical USB."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
here=Path(__file__).resolve().parent
workspace=here.parents[2]
fixtures=workspace/'Ghidra/Alphasmart Neo/SmartApplets'
expected={'os3kneorom.os3kos':'32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0',
          'smallos3kneorom.os3kos':'6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523'}
for name,digest in expected.items():
    if hashlib.sha256((fixtures/name).read_bytes()).hexdigest()!=digest:
        raise SystemExit(f'FAIL unsupported fixture hash: {name}')
with tempfile.TemporaryDirectory(prefix='betasync-file-management-') as directory:
    root=Path(directory);roms=root/'roms/asneo';roms.mkdir(parents=True)
    for name in expected:(roms/name).symlink_to(fixtures/name)
    result=subprocess.run([str(workspace/'mame/neodiag'),'asneo','-rompath',str(root/'roms'),
        '-nvram_directory',str(root/'nvram'),'-cfg_directory',str(root/'cfg'),'-video','none',
        '-sound','none','-nothrottle','-autoboot_delay','0','-autoboot_script',str(here/'file-management-probe.lua'),
        '-seconds_to_run','20'],cwd=root,env={**os.environ,'SDL_VIDEODRIVER':'dummy'},
        stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=60)
    if result.returncode or 'PASS original file-management helpers: 4 cases' not in result.stdout or 'FAIL file-management' in result.stdout:
        raise SystemExit('FAIL original file-management probe\n'+result.stdout[-2000:])
    print('PASS original Neo metadata apply/export, empty file creation/export and tombstone append scan')
    print('4 isolated cases in disposable RAM; no flash programming, USB, screens or saved sessions; temporary state removed')
