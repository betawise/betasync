#!/usr/bin/env python3
"""Scan exact filename/record/table copies in disposable AS3000 RAM; no screens."""
from pathlib import Path
import hashlib
import json
import os
import random
import string
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
FIXTURES = ROOT / 'mame/roms/asma3k'
EXPECTED = {
    'os3krom.os3kos': '732dca63399d883071ce41cc07ad352fa19c506b7b8c307ace16d5c53e6f8708',
    'smallos3krom.os3kos': '479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874',
}
for filename, digest in EXPECTED.items():
    assert hashlib.sha256((FIXTURES / filename).read_bytes()).hexdigest() == digest
rng = random.Random(20261203)
names = [''.join(rng.choice(string.ascii_letters + string.digits) for _ in range(15)) for _ in range(60)]
assert len({name[:8] for name in names}) == len(names)
assert len({name[-8:] for name in names}) == len(names)

def hits(data, needle):
    result = []
    pos = data.find(needle)
    while pos >= 0:
        result.append(pos)
        pos = data.find(needle, pos + 1)
    return result

for scenario in ('created', 'read-retained', 'read-cleared'):
    with tempfile.TemporaryDirectory(prefix='as3000-filename-copies-') as directory:
        work = Path(directory)
        script = work / 'probe.lua'
        script.write_text('local scenario=' + json.dumps(scenario) + '\nlocal names=' + '{' + ','.join(json.dumps(n) for n in names) + '}\n' + (HERE / 'filename-copies.lua').read_text())
        (work / 'start.cmd').write_text('g\n')
        result = subprocess.run([
            str(ROOT / 'mame/mame'), 'asma3k', '-rompath', str(ROOT / 'mame/roms'),
            '-nvram_directory', str(work / 'nvram'), '-cfg_directory', str(work / 'cfg'),
            '-video', 'none', '-sound', 'none', '-nothrottle', '-debug', '-debugger', 'none',
            '-debugscript', str(work / 'start.cmd'), '-autoboot_delay', '0',
            '-autoboot_script', str(script), '-seconds_to_run', '300',
        ], cwd=work, env={**os.environ, 'SDL_VIDEODRIVER': 'dummy'}, capture_output=True, text=True, timeout=120)
        assert result.returncode == 0 and 'PASS filename copy experiment' in result.stdout and 'FAIL filename' not in result.stdout, result.stdout[-3000:] + result.stderr[-1000:]
        phases = {label: (work / (label + '.ram')).read_bytes() for label in (('created', 'pre-smallrom', 'smallrom') if scenario == 'created' else ('created', 'name-read', 'pre-smallrom', 'smallrom'))}
        baseline = phases['pre-smallrom']
        first, stride = 0x1042, 72
        table = baseline[first:first + 61 * stride]
        records = [table[i * stride:(i + 1) * stride] for i in range(1, 61)]
        summary = {}
        for label, ram in phases.items():
            assert len(ram) == 0x40000
            extras, missing, fragments, record_extras, current_extras = [], [], [], [], []
            for i, name in enumerate(names, 1):
                address = first + i * stride + 52
                positions = hits(ram, name.encode())
                if address not in positions:
                    missing.append(i)
                extras.extend({'id': i, 'address': hex(p)} for p in positions if p != address)
                for part in (name[:8], name[-8:]):
                    fragments.extend({'id': i, 'part': part, 'address': hex(p)} for p in hits(ram, part.encode()) if not any(s <= p < s + 15 for s in positions))
                record_extras.extend({'id': i, 'address': hex(p)} for p in hits(ram, records[i-1]) if p != first + i * stride)
            for i in range(1, 61):
                address = first + i * stride
                current_extras.extend({'id': i, 'address': hex(p)} for p in hits(ram, ram[address:address+stride]) if p != address)
            summary[label] = {'extra_names': extras, 'missing_primary_names': missing, 'unmatched_8_byte_fragments': fragments,
                              'extra_original_records': record_extras, 'extra_current_records': current_extras, 'original_table_matches': [hex(p) for p in hits(ram, table)],
                              'changed_table_slots': [i for i in range(61) if ram[first+i*stride:first+(i+1)*stride] != table[i*stride:(i+1)*stride]]}
        print(json.dumps({'scenario': scenario, 'phases': summary}, indent=2))
        # Exact known residues/output copies; no new unidentified full copies.
        assert summary['created']['extra_names'] == [{'id': 60, 'address': '0x3efc4'}]
        if scenario != 'created':
            assert summary['name-read']['extra_names'] == [{'id': 60, 'address': '0x38200'}]
        expected_before = ([{'id': 60, 'address': '0x3efc4'}] if scenario == 'created' else
                           [{'id': 60, 'address': '0x38200'}] if scenario == 'read-retained' else [])
        assert summary['pre-smallrom']['extra_names'] == expected_before
        expected_after = [{'id': 60, 'address': '0x38200'}] if scenario == 'read-retained' else []
        assert summary['smallrom']['extra_names'] == expected_after
        for label in phases:
            assert not summary[label]['extra_original_records']
            assert not summary[label]['extra_current_records']
            if label != 'smallrom':
                assert not summary[label]['unmatched_8_byte_fragments']
                assert summary[label]['original_table_matches'] == ['0x1042']
                assert not summary[label]['missing_primary_names']
        assert summary['smallrom']['missing_primary_names'] == [13, 14, 43]
        assert summary['smallrom']['changed_table_slots'] == [13, 14, 43]
        # These are surviving pieces at their original inline-name addresses.
        assert [(r['id'], r['address']) for r in summary['smallrom']['unmatched_8_byte_fragments']] == [(14, '0x146d'), (43, '0x1c8e')]
        print('PASS ' + scenario + ': exact RAM scans; temporary state removed')
