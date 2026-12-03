#!/usr/bin/env python3
"""Build archived 1 KiB research payloads offline; never access USB hardware."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
manifest = json.loads((HERE / 'bootstrap-builds.json').read_text())
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--variant', choices=manifest, default='warm-probe')
parser.add_argument('--output', type=Path, required=True, help='binary output path')
args = parser.parse_args()
record = manifest[args.variant]
with tempfile.TemporaryDirectory(prefix='betasync-bootstrap-build-') as tmp:
    work = Path(tmp)
    commands = [
        ['m68k-linux-gnu-gcc', '-m68000', '-c', str(HERE / record['source']), '-o', str(work / 'payload.o')],
        ['m68k-linux-gnu-ld', '-Ttext=0', '-e', 'find_direct_flag', str(work / 'payload.o'), '-o', str(work / 'payload.elf')],
        ['m68k-linux-gnu-objcopy', '-O', 'binary', '-j', '.text', str(work / 'payload.elf'), str(work / 'payload.bin')],
    ]
    for command in commands:
        subprocess.run(command, check=True)
    blob = (work / 'payload.bin').read_bytes()
    symbols = {row.split()[2]: int(row.split()[0], 16) for row in subprocess.check_output(
        ['m68k-linux-gnu-nm', '-n', str(work / 'payload.elf')], text=True).splitlines()
        if len(row.split()) == 3}
    digest = hashlib.sha256(blob).hexdigest()
    assert len(blob) == 1024, len(blob)
    assert symbols['last_trace_pc'] == 0x3fc and blob[0x3fc:] == bytes(4)
    assert int.from_bytes(blob[8:12], 'big') == symbols['find_direct_flag']
    assert digest == record['sha256'], (digest, record['sha256'])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(blob)
print(json.dumps({'variant': args.variant, 'bytes': len(blob), 'sha256': digest,
                  'output': str(args.output), 'status': 'research-only; not file-preserving'}, indent=2))
