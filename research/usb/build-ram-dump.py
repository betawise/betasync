#!/usr/bin/env python3
"""Build the recovery payload; check or update its embedded browser bytes."""
from pathlib import Path
import argparse
import re
import subprocess
import tempfile


def build_payload(directory):
    source = Path(__file__).with_name('as3000-ram-dump.S')
    obj, elf, binary = (directory/name for name in ('dump.o', 'dump.elf', 'dump.bin'))
    subprocess.run(['m68k-linux-gnu-gcc', '-m68000', '-c', str(source), '-o', str(obj)], check=True)
    subprocess.run(['m68k-linux-gnu-ld', '-Ttext=0', '-e', 'as3000_ram_dump_bus_error', str(obj), '-o', str(elf)], check=True)
    subprocess.run(['m68k-linux-gnu-objcopy', '-O', 'binary', '-j', '.text', str(elf), str(binary)], check=True)
    return binary.read_bytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--write', action='store_true', help='update capture-commands.js; default checks without writing')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='recovery-payload-') as directory:
        payload = build_payload(Path(directory))
    target = Path(__file__).resolve().parents[2]/'src/recovery/capture-commands.js'
    source = target.read_text()
    pattern = r'(export const RAM_DUMP_PAYLOAD = Uint8Array\.of\(\n)(.*?)(\n\);)'
    match = re.search(pattern, source, re.S)
    assert match, 'embedded payload missing'
    if args.write:
        rows = ['  ' + ', '.join(f'0x{b:02x}' for b in payload[i:i+12]) + ',' for i in range(0, len(payload), 12)]
        source = source[:match.start(2)] + '\n'.join(rows) + source[match.end(2):]
        target.write_text(source)
    else:
        embedded = bytes(int(b, 16) for b in re.findall(r'0x([0-9a-fA-F]{2})\b', match[2]))
        assert embedded == payload, 'embedded payload differs; run research/usb/build-ram-dump.py --write'
    assert len(payload) <= 0x400, 'recovery upload extends beyond reviewed low-RAM staging area'
    print(f'PASS: {len(payload)} browser payload bytes match linked assembly')


if __name__ == '__main__':
    main()
