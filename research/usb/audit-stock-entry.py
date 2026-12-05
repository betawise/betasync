#!/usr/bin/env python3
"""Recheck static stock-Neo USB-entry anchors. No device or saved RAM access.

This is a bounded static audit, not proof against every computed/indirect path
and not physical USB or keyboard acceptance. See stock-mode-entry.md.
"""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def load(relative, digest):
    blob = (ROOT / relative).read_bytes()
    assert hashlib.sha256(blob).hexdigest() == digest, relative
    return blob


def occurrences(blob, needle, base=0, alignment=1):
    return [base + i for i in range(0, len(blob) - len(needle) + 1, alignment)
            if blob[i:i + len(needle)] == needle]


roms = {r['name']: r for r in json.loads(
    (ROOT / 'betawise/research/abi-audit/rom-inventory.json').read_text())}
layouts = {
    'neo_3_15': dict(flag=0x13cf9, sequences=0x44f6a8,
                     set_sites=[0x41cdbc, 0x440c66, 0x440cfa],
                     clear=0x41cac2, recognizer=0x440b8e,
                     hid_table=0x44f668, direct=0x440d7e,
                     caller=0x41cdee),
    'neo_3_01': dict(flag=0x5955, sequences=0x5f198c,
                     set_sites=[0x5cc438, 0x5e856e, 0x5e8602],
                     clear=0x5cc168, recognizer=0x5e8496),
}
sequence_bytes = bytes.fromhex(
    'e0e1e2e3e4 0102040307 f0f1f2f3f4 0703010402')
loaded = {}
for name, layout in layouts.items():
    record = roms[name]
    blob = load(record['path'], record['sha256'])
    base = record['base']
    loaded[name] = blob
    at = lambda address, length: blob[address-base:address-base+length]
    flag = layout['flag'].to_bytes(4, 'big')
    assert at(layout['sequences'], 20) == sequence_bytes
    private = {layout['recognizer'], *layout['set_sites'][1:]}
    if 'direct' in layout:
        private.add(layout['direct'])
    assert not set(record['targets']).intersection(private)
    # All aligned immediate byte writes of 1 to the known mode flag.
    assert occurrences(blob, bytes.fromhex('13fc0001') + flag, base, 2) == layout['set_sites']
    assert at(layout['clear'], 6) == bytes.fromhex('4239') + flag
    if name == 'neo_3_15':
        assert int.from_bytes(at(layout['hid_table'] + 9*4, 4), 'big') == layout['recognizer']
        assert occurrences(blob, layout['recognizer'].to_bytes(4, 'big'), base) == [0x44f68c]
        assert occurrences(blob, layout['direct'].to_bytes(4, 'big'), base) == [layout['caller'] + 2]
        assert at(layout['caller'], 6) == bytes.fromhex('4eb900440d7e')
        # Mode predicate precedes the existing-mode write: it cannot initiate entry.
        assert at(0x41cdaa, 20) == bytes.fromhex(
            '103900013cf9 08800004 7201 b081 660000b8 13fc')
    print(f'PASS {name}: mode writes, initial clear, four report sequences' +
          (', HID SET_REPORT dispatch and direct-loop caller' if name == 'neo_3_15' else ''))

blob = loaded['neo_3_15']


def word(address, signed=False):
    return int.from_bytes(blob[address-0x410000:address-0x410000+2], 'big', signed=signed)


# The shortcut tables store branch offsets in reverse key-search order.
def shortcuts(table, keys, count, bias):
    return {((word(keys + i*2)-bias) & 0xffff):
            table + word(table + (count-1-i)*2, signed=True)
            for i in range(count)}


first = shortcuts(0x41831e, 0x41834c, 23, 0)
second = shortcuts(0x4183bc, 0x4183e8, 22, 0x3fdc)
assert first[0xc024] == 0x41837a  # guarded shortcut suppression
assert second[0xc024] == 0x4184b2  # Ctrl+Command+U (physical U = 0x24)
at = lambda address, length: blob[address-0x410000:address-0x410000+length]
assert at(0x4184f6, 8) == bytes.fromhex('4296 42b9000035ec')
assert at(0x418534, 6) == bytes.fromhex('4eb900410070')
assert at(0x410194, 6) == bytes.fromhex('487900410b26')
assert at(0x410b2c, 6) == bytes.fromhex('487900410b60')
assert at(0x44057c, 8) == bytes.fromhex('7c60 cc3900013d06')
assert at(0x4405b8, 6) == bytes.fromhex('0c060020 6628')
assert at(0x440d1c, 4) == bytes.fromhex('4214 4eb9')
print('PASS Neo 3.15: Ctrl+Command+U selects applet 0; System callback anchors')
assert at(0x41d1ea, 8) == bytes.fromhex('42a7 4eb900423068')
assert at(0x42309e, 6) == bytes.fromhex('4a2f000f 6712')
assert at(0x4230ae, 6) == bytes.fromhex('4eb900418794')
print('PASS connected key path: GetKey(0) skips SystemHandleEvents')

applets = [
    ('AlphaWord Plus 3.04', 'Ghidra/Alphasmart Neo/SmartApplets/alphawordplus.os3kapp',
     'a8ae516734a0e0b2e19d51ffb7dff3893074ca733fa40207cbff7ead1433f29e', 0x94),
    ('Control Panel 1.7', 'Ghidra/NEOManager3_9_3USPC-extracted/payload/Program Files/AlphaSmart/AlphaSmart Manager 2/SmartApplets/ControlPanel.OS3KApp',
     '503e2aaa9ebdb85b7a693d0c75f8e1687da6cef16411cc27d66915cbae28c3f6', 0x1f30),
    ('Calculator', 'Ghidra/Alphasmart Neo/SmartApplets/calculator.os3kapp',
     '580b066bb82f55f902313f5363d51ed12bc2497f3c0a8ff8bf650d5b04d89ea4', 0x168),
]
for name, path, digest, entry in applets:
    app = load(path, digest)
    assert int.from_bytes(app[0x84:0x88], 'big') == entry
    if name.startswith('AlphaWord'):
        keys = app[0x5d80:0x5d8b]
        assert keys == bytes.fromhex('01040a0c0e0f26272c2d3c')
        assert 0x24 not in keys and 0x29 not in keys
    for pointer in [0x13cf9, 0x5955, 0x440b8e, 0x440d7e, 0x44044e, 0x44047c]:
        assert pointer.to_bytes(4, 'big') not in app, (name, hex(pointer))
    print(f'PASS {name}: image identity/entry and no literal private-mode pointers')
print('Static anchors only; indirect paths and physical enumeration are not certified.')
