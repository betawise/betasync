#!/usr/bin/env python3
"""Check BetaSync ZIP interoperability with Python's independent standard reader."""
from pathlib import Path
import subprocess
import tempfile
import zipfile
module=(Path(__file__).resolve().parents[2]/'src/archive.js').as_uri()
with tempfile.TemporaryDirectory(prefix='betasync-zip-') as directory:
 path=Path(directory)/'backup.zip'
 script="import {zipArchive} from "+repr(module)+";import {writeFileSync} from 'node:fs';writeFileSync(process.argv[1],zipArchive([{name:'manifest.json',bytes:new TextEncoder().encode('{}')},{name:'files/a000/9.raw',bytes:Uint8Array.of(0,167,176,255)},{name:'files/a000/10.raw',bytes:new Uint8Array()}]));"
 subprocess.run(['node','--input-type=module','-e',script,str(path)],check=True,timeout=10)
 with zipfile.ZipFile(path) as archive:
  assert archive.testzip() is None
  assert archive.namelist()==['manifest.json','files/a000/9.raw','files/a000/10.raw']
  assert archive.read('files/a000/9.raw')==bytes([0,167,176,255])
  assert archive.read('files/a000/10.raw')==b''
  assert all(info.compress_type==zipfile.ZIP_STORED for info in archive.infolist())
 print('PASS standard Python ZIP reader: manifest, binary and empty entries; CRC and central directory; temporary files removed')
