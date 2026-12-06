#!/usr/bin/env python3
"""Disposable stock AS3000 AlphaWord UI and power-on recovery copy experiment."""
from pathlib import Path
import hashlib
import asyncio
import importlib.util
import json
import os
import random
import string
import socket
import struct
import threading
import time
import subprocess
import sys
import argparse
import tempfile

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
ROM = ROOT / 'mame/roms/asma3k'
HASHES = {
    'os3krom.os3kos': '732dca63399d883071ce41cc07ad352fa19c506b7b8c307ace16d5c53e6f8708',
    'smallos3krom.os3kos': '479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874',
    'alphawordplus.os3kapp': '22fc6a9b7ab96b332965074d81e88a61574c82bd118cd0a5122ff17eda348515',
}
images = {}
for filename, digest in HASHES.items():
    images[filename] = (ROM / filename).read_bytes()
    assert hashlib.sha256(images[filename]).hexdigest() == digest
fm_path = ROOT / 'betawise/applets/FileManager/build/FileManager.OS3KApp'
fm_image = fm_path.read_bytes()
elf_symbols = subprocess.check_output(['m68k-linux-gnu-nm', '-n', str(fm_path.with_suffix('.elf'))], text=True)
assert '80000000 b g_state' in elf_symbols, 'Unsupported File Manager g_state location'
assert len(fm_image) == int.from_bytes(fm_image[4:8], 'big') and fm_image[-4:] == bytes.fromhex('cafefeed')
rng = random.Random(20261203)
names = [''.join(rng.choice(string.ascii_letters + string.digits) for _ in range(15)) for _ in range(60)]
CASES = ['baseline1'] + [f'{kind}{i}' for kind in ('list', 'rename') for i in (13, 14, 43, 55)]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('cases', nargs='*', metavar='CASE', help='Optional subset: ' + ', '.join(CASES))
args = parser.parse_args()
if any(case not in CASES for case in args.cases):
    parser.error('Unknown case; choose from ' + ', '.join(CASES))

def run(scenario):
    with tempfile.TemporaryDirectory(prefix='as3000-filename-ui-') as directory:
        work = Path(directory)
        nv = work / 'nvram/asma3k'
        nv.mkdir(parents=True)
        flash = bytearray(b'\xff' * 0x100000)
        system, small, alpha = (images[n] for n in HASHES)
        flash[:len(small)] = small
        flash[0xc0000:] = system[:0x40000]
        flash[0x4000:0x7bf0] = system[0x40000:]
        flash[0x8000:0x8000+len(alpha)] = alpha
        fm = fm_image
        offset = 0x8000 + len(alpha)
        flash[offset:offset+len(fm)] = fm
        assert len(flash) == 0x100000
        if sys.byteorder == 'little':
            flash[0::2], flash[1::2] = flash[1::2], flash[0::2]
        (nv / 'flash').write_bytes(flash)
        script = work / 'probe.lua'
        script.write_text('local chord_only=false' + '\nlocal scenario=' + json.dumps(scenario) + '\nlocal names={' + ','.join(json.dumps(n) for n in names) + '}\n' + (HERE / 'filename-ui-copies.lua').read_text())
        (work / 'start.cmd').write_text('g\n')
        errors = []
        done = threading.Event()
        with socket.socket() as reserve:
            reserve.bind(('127.0.0.1', 0))
            port = reserve.getsockname()[1]
        async def host_async():
            async def until(predicate, label, seconds=100):
                deadline = time.monotonic() + seconds
                while not predicate():
                    if done.is_set():
                        raise RuntimeError('emulator exited before ' + label)
                    assert time.monotonic() < deadline, label + ' deadline'
                    await asyncio.to_thread(done.wait, 0.01)
            reader = writer = None
            deadline = time.monotonic() + 30
            while not done.is_set():
                try:
                    reader, writer = await asyncio.open_connection('127.0.0.1', port)
                    break
                except ConnectionRefusedError:
                    assert time.monotonic() < deadline, 'USB socket readiness deadline'
                    await asyncio.to_thread(done.wait, 0.01)
            if writer is None:
                return
            spec = importlib.util.spec_from_file_location('filename_usb_bridge', ROOT / 'mame-usb/scripts/alphasmart/usbip.py')
            bridge = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(bridge)
            chip = bridge.Chip(reader, writer)
            try:
                await until(lambda: (work / 'attach-ready').exists(), 'USB attach phase')
                assert await chip.request(7) == (0, b'')  # VBUS without premature bus reset.
                await until(lambda: (work / 'usb-initialized').exists(), 'native USB initialization')
                async with asyncio.timeout(25):
                    await chip.ready(enabled=False)
                    await chip.request(2)
                    await chip.ready()
                    await chip.control(struct.pack('<BBHHH', 0, 5, 1, 0, 0))
                    device = await chip.descriptor(1, 18)
                    assert len(device) == 18 and device[8:12] == bytes.fromhex('1e0801bd'), device.hex()
                    config = await chip.descriptor(2, 9)
                    config = await chip.descriptor(2, int.from_bytes(config[2:4], 'little'))
                    await chip.control(struct.pack('<BBHHH', 0, 9, 1, 0, 0))
                    export = bridge.Export(chip)
                    export.device, export.config = device, config
                    endpoints = {}
                    offset = 0
                    while offset < len(config):
                        length = config[offset]
                        assert length >= 2
                        d = config[offset:offset+length]
                        if d[1] == 5 and d[3] & 3 == 2:
                            endpoints[bool(d[2] & 0x80)] = d[2] & 15
                        offset += length
                    assert set(endpoints) == {False, True}
                    async def send(data):
                        await export.bulk(0, endpoints[False], data, len(data))
                    async def receive():
                        return await export.bulk(1, endpoints[True], b'', 8)
                    await send(b'\x01')
                    assert await receive() == b'\x02\x20'
                    await send(b'?\xff\x00reset')
                    await send(b'?Swtch\x00\x00')
                    assert await receive() == b'Switched'
                    (work / 'handshaken').touch()
                await asyncio.to_thread(done.wait, 100)
            finally:
                writer.close()
                await writer.wait_closed()
        def host():
            try:
                asyncio.run(host_async())
            except Exception as error:
                if not done.is_set():
                    errors.append(repr(error))
        thread = threading.Thread(target=host, daemon=True)
        thread.start()
        result = subprocess.run([
            str(ROOT / 'mame-usb/asma3k'), 'asma3k', '-rompath', str(ROOT / 'mame/roms'),
            '-nvram_directory', str(work / 'nvram'), '-cfg_directory', str(work / 'cfg'),
            '-video', 'none', '-sound', 'none', '-nothrottle', '-usb', f'socket.127.0.0.1:{port}', '-debug', '-debugger', 'none',
            '-debugscript', str(work / 'start.cmd'), '-autoboot_delay', '0',
            '-autoboot_script', str(script), '-seconds_to_run', '300',
        ], cwd=work, env={**os.environ, 'SDL_VIDEODRIVER': 'dummy'}, capture_output=True, text=True, errors="replace", timeout=120)
        done.set()
        thread.join(timeout=2)
        print(result.stdout)
        assert not errors, errors
        if result.returncode or 'PASS filename UI copy' not in result.stdout or 'FAIL filename UI' in result.stdout:
            raise SystemExit(result.stderr[-1000:])
        phases = {p.stem: p.read_bytes() for p in sorted(work.glob('*.ram'))}
        base = phases['pre-reset']
        table, stride = 0x1042, 72
        def hits(data, needle):
            positions = []
            pos = data.find(needle)
            while pos >= 0:
                positions.append(pos)
                pos = data.find(needle, pos + 1)
            return positions
        damaged = sorted({i for label in ('password', 'smallrom', 'connected', 'handshaken') if label in phases for i in range(61) if base[table+i*stride:table+(i+1)*stride] != phases[label][table+i*stride:table+(i+1)*stride]})
        report = {'scenario': scenario, 'changed_slots': damaged, 'phases': {}}
        for label, ram in phases.items():
            assert len(ram) == 0x40000
            extra_names = {}
            for i, name in enumerate(names, 1):
                positions = [hex(p) for p in hits(ram, name.encode()) if p != table+i*stride+52]
                if positions:
                    extra_names[i] = positions
            lcd = (work / (label + '.lcd')).read_bytes().translate(bytes.maketrans(bytes([0,1,2,3]), b'gypq'))
            fragments = []
            for i, name in enumerate(names, 1):
                expected = table+i*stride+52
                for offset in (0,7):
                    for pos in hits(ram, name[offset:offset+8].encode()):
                        if pos != expected+offset and not any(start <= pos < start+15 for start in hits(ram,name.encode())):
                            fragments.append({'id': i, 'address': hex(pos), 'part': 'prefix' if offset==0 else 'suffix'})
            fm = int.from_bytes(ram[0x34d6:0x34da],'big')
            fm_index = None
            if 0x4558 <= fm <= 0x3d800-524:
                count = int.from_bytes(ram[fm+518:fm+520],'big')
                if count == 60:
                    ids = [int.from_bytes(ram[fm+8+2*i:fm+10+2*i],'big') for i in range(count)]
                    if ids == list(range(1,61)):
                        fm_index = {'address': hex(fm+8), 'count': count, 'choice': int.from_bytes(ram[fm+520:fm+522],'big')}
            row = {'extra_names': extra_names, 'lcd_names': [i for i,name in enumerate(names,1) if name.encode() in lcd], 'extra_8_byte_fragments': fragments,
                   'file_manager_id_index': fm_index, 'changed_slots': [i for i in range(61) if ram[table+i*stride:table+(i+1)*stride] != base[table+i*stride:table+(i+1)*stride]], 'missing_names': [i for i, name in enumerate(names,1) if ram[table+i*stride+52:table+i*stride+67] != name.encode()], 'affected_extents': {}}
            for i in sorted(set(damaged + [13, 14, 43, 55])):
                address = table + i*stride
                record = base[address:address+stride]
                values = [int.from_bytes(record[o:o+4], 'big') for o in (0,4,8,12)]
                entry = {'values_start_length_saved_capacity': values,
                         'current_start_length_saved_capacity': [int.from_bytes(ram[address+o:address+o+4], 'big') for o in (0,4,8,12)]}
                for key, needle in (('record72',record), ('extent16',record[:16]), ('start_length8',record[:8])):
                    entry[key] = [hex(p) for p in hits(ram, needle) if not table <= p < 0x3442]
                start = record[:4]
                entry['untyped_record_refs'] = [hex(p) for p in hits(ram,address.to_bytes(4,'big')) if not table <= p < 0x3442]
                entry['untyped_length_refs'] = [hex(p) for p in hits(ram,record[4:8]) if not table <= p < 0x3442] if values[1] else []
                entry['untyped_start_refs'] = [hex(p) for p in hits(ram,start) if not table <= p < 0x3442] if values[0] else []
                row['affected_extents'][i] = entry
            report['phases'][label] = row
        assert not report['phases']['pre-reset']['missing_names']
        assert report['phases']['handshaken']['missing_names'] == [13, 14, 43]
        assert damaged == [13, 14, 43]
        for label in ('password','smallrom','connected','handshaken'):
            assert not report['phases'][label]['extra_names']
            assert not report['phases'][label]['lcd_names']
            assert not report['phases'][label]['extra_8_byte_fragments']
            for entry in report['phases'][label]['affected_extents'].values():
                assert not entry['record72'] and not entry['extent16'] and not entry['start_length8']
        if scenario.startswith('rename'):
            target = int(scenario[6:])
            assert report['phases']['rename-open']['extra_names'].get(target) == ['0x3ff8c']
            assert target in report['phases']['rename-open']['lcd_names']
            assert report['phases']['fm-list-target']['extra_names'].get(target) == ['0x3ff38']
            for label in ('rename-open', 'password', 'smallrom', 'connected', 'handshaken'):
                index = report['phases'][label]['file_manager_id_index']
                assert index and index['count'] == 60 and index['choice'] == target-1
        elif scenario.startswith('list'):
            assert int(scenario[4:]) in report['phases']['list-target']['lcd_names']
            assert not report['phases']['pre-reset']['extra_names']
        assert (nv / 'flash').read_bytes() == flash, 'flash changed during read-only UI/entry experiment'
        print(json.dumps(report, indent=2))
        print('PASS exact filename/extent scans: ' + scenario + '; disposable state removed')
        return report

print(json.dumps({'identities': {**HASHES, 'file_manager': hashlib.sha256(fm_image).hexdigest(),
    'emulator': hashlib.sha256((ROOT / 'mame-usb/asma3k').read_bytes()).hexdigest(),
    'usb_bridge': hashlib.sha256((ROOT / 'mame-usb/scripts/alphasmart/usbip.py').read_bytes()).hexdigest(),
    'lua_probe': hashlib.sha256((HERE / 'filename-ui-copies.lua').read_bytes()).hexdigest()}}))
for scenario in args.cases or CASES:
    run(scenario)
