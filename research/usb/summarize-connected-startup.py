#!/usr/bin/env python3
"""Assert ordered connected-startup landmarks and summarize a host trace.

Counts are recorded instruction lines, not cycle counts: MAME collapses loops
and the capture deliberately omits logging one original clock-wait loop.
"""
import argparse
import collections
import json
from pathlib import Path
import re

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('capture', type=Path)
a = p.parse_args()
cfg = json.loads((a.capture/'manifest.json').read_text())
profile = {
    'as3000': dict(init_call=0x4c745a, init_entry=0x4c7470, init_return=0x4c745c,
                   handler_slot=0x3dfa, handler_store=0x4c7c70,
                   selection_call=0x4c7460, selection_entry=0x4c8824, selection_return=0x4c7464,
                   sleep_entry=0x4cf66c, hot_sleep_call=0x4d1a54, hot_sleep_return=0x4d1a5a,
                   init_dispatch=0x4c78b6, callback_calls=[0x4c7ce6, 0x4c7e50]),
    'neo_3_01': dict(init_call=0x5c6cac, init_entry=0x5c6cc2, init_return=0x5c6cae,
                     handler_slot=0x3e52, handler_store=0x5c74c2,
                     selection_call=0x5c6cb2, selection_entry=0x5c808a, selection_return=0x5c6cb6,
                     sleep_entry=0x5d376a, hot_sleep_call=0x5d5b5c, hot_sleep_return=0x5d5b62,
                     init_dispatch=0x5c7108, callback_calls=[0x5c7538, 0x5c76a2]),
    'neo_3_15': dict(init_call=0x4171b2, init_entry=0x4171d2, init_return=0x4171b4,
                     handler_slot=0x3e8a, handler_store=0x417ab4,
                     selection_call=0x4171bc, selection_entry=0x41880a, selection_return=0x4171c0,
                     sleep_entry=0x424780, hot_sleep_call=0x426fbc, hot_sleep_return=0x426fc2,
                     init_dispatch=0x41762a, callback_calls=[0x417b24, 0x417ca6]),
}[cfg['variant']]
landmarks = {**cfg['points'], **{k: v for k, v in profile.items()
                                  if k not in ('handler_slot', 'callback_calls')}}
indices = collections.defaultdict(list)
callbacks = []
callback_returns = {}
init_order = []
init_seen = set()
last_aline = None
n = 0
reached = False
in_usb = False
usb_body_lines = 0
usb_alines = []
usb_indirect_calls = []
previous = None
for line in (a.capture/'warm.trace').open():
    match = re.match(r'^([0-9A-F]+): (.*)', line)
    if not match:
        continue
    pc, text = int(match[1], 16), match[2].strip()
    n += 1
    for key, address in landmarks.items():
        if pc == address:
            indices[key].append(n)
    if pc in profile['callback_calls']:
        assert text == 'jsr     (A0)', (hex(pc), text)
        callbacks.append((pc, n))
    if pc - 2 in profile['callback_calls']:
        assert previous and previous[1] == 'rts', (hex(pc), previous)
        callback_returns[pc] = n
    if 'opcode 1010' in text:
        last_aline = dict(pc=f'{pc:06X}', instruction=text, index=n)
    for applet in cfg['applets']:
        if pc == applet['entry'] and pc not in init_seen:
            # Hash-pinned ROM dispatch: PEA #0x18; MOVEA (A2),A0; JSR (A0).
            assert previous and previous[0] == profile['init_dispatch'], (applet['name'], previous)
            init_seen.add(pc)
            init_order.append(applet['name'])
    if pc == cfg['points']['usb_entry']:
        in_usb = True
        assert previous and previous[1].startswith('jsr'), previous
        usb_caller = previous[0]
        callbacks_before_usb = list(callbacks)
        returns_before_usb = dict(callback_returns)
        last_aline_before_usb = last_aline
    if in_usb and pc != cfg['points']['after_clear']:
        usb_body_lines += 1
        if 'opcode 1010' in text:usb_alines.append(f'{pc:06X}: {text}')
        if text.startswith('jsr') and '(' in text:usb_indirect_calls.append(f'{pc:06X}: {text}')
    previous = pc, text
    if pc == cfg['points']['after_clear']:
        reached = True
        break
assert reached, 'early mode-clear endpoint missing'
assert init_order == ['DebugTool', 'MicroPython', 'AlphaWordPlus'], init_order
for key in ('main_entry', 'init_entry', 'init_return', 'handler_store',
            'selection_entry', 'selection_return', 'hot_sleep_call', 'hot_sleep_return',
            'attach_dispatch', 'usb_entry', 'clear', 'after_clear'):
    assert indices[key], key
assert indices['main_entry'][0] < indices['init_entry'][0]
assert indices['init_entry'][0] < indices['init_return'][0] < indices['usb_entry'][0]
assert indices['init_return'][0] < indices['selection_entry'][0] < indices['selection_return'][0]
assert indices['selection_return'][0] < indices['handler_store'][0] < callbacks_before_usb[0][1]
assert indices['attach_dispatch'][0] < indices['usb_entry'][0] < indices['clear'][0] < indices['after_clear'][0]
assert callbacks_before_usb and returns_before_usb
first_call, first_call_index = callbacks_before_usb[0]
assert first_call + 2 in returns_before_usb
last_return, last_return_index = max(returns_before_usb.items(), key=lambda item: item[1])
result = dict(
    variant=cfg['variant'], passed=True, applet_order=init_order,
    setup='synthetic SmallROM warm continuation; fresh disposable initialized RAM; guest T off',
    connection='GPIO cable inputs only; no Neo USB enumeration' if cfg['neo'] else 'local PDIUSBD11 host attach/reset',
    path={key: f'{landmarks[key]:06X}' for key in
          ('main_entry', 'init_entry', 'init_return', 'selection_entry', 'selection_return',
           'handler_store', 'attach_dispatch', 'usb_entry', 'clear', 'after_clear')},
    usb_caller=f'{usb_caller:06X}', handler_slot=f'{profile["handler_slot"]:06X}',
    first_callback=f'{first_call:06X}', first_callback_return=f'{first_call+2:06X}',
    last_callback_return=f'{last_return:06X}',
    callback_counts={f'{pc:06X}': sum(p == pc for p, _ in callbacks_before_usb)
                     for pc in profile['callback_calls']},
    recorded_lines_inside_init=indices['init_return'][0]-indices['init_entry'][0],
    recorded_lines_inside_selection=indices['selection_return'][0]-indices['selection_entry'][0],
    recorded_lines_in_hot_sleep=indices['hot_sleep_return'][0]-indices['hot_sleep_call'][0],
    recorded_lines_before_init_return=indices['init_return'][0],
    recorded_lines_before_first_callback=first_call_index,
    recorded_lines_last_callback_to_usb=indices['usb_entry'][0] - last_return_index,
    last_aline_before_usb=last_aline_before_usb,
    usb_pre_clear_recorded_lines=usb_body_lines,
    usb_pre_clear_alines=usb_alines, usb_pre_clear_indirect_calls=usb_indirect_calls,
    instruction_counts_are_partial=True,
)
(a.capture/'summary.json').write_text(json.dumps(result, indent=2)+'\n')
print(json.dumps(result, indent=2))
