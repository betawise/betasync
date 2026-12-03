#!/usr/bin/env python3
"""Export reviewed, scenario-scoped call policies and both complementary lists."""
import argparse
import json
from pathlib import Path

HERE=Path(__file__).resolve().parent
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('captures',nargs=3,type=Path)
p.add_argument('--output',type=Path,default=HERE/'startup-call-policies')
a=p.parse_args();a.output.mkdir(parents=True,exist_ok=True)
rows=[]
def hx(v):return None if v is None else f'0x{v:08X}'
for capture in a.captures:
    cfg=json.loads((capture/'manifest.json').read_text())
    audit=json.loads((capture/'call-audit.json').read_text())
    assert audit['endpoint_reached'] and not audit['unmatched_returns'] and not audit['unresolved_effective_addresses']
    assert len(audit['must_enter_calls'])==5 and len(audit['unsafe_step_over_calls'])==3
    assert all(not c.get('opaque_returns') for c in audit['calls'])
    def edge(c):
        return dict(call_pc=hx(c['call_pc']),target=hx(c['target']),return_pc=hx(c['return_pc']),
                    observed_calls=c['calls'],observed_returns=c['returned'],
                    classification=c['classification'],reasons=c['reasons'])
    safe=[c for c in audit['calls'] if c['classification']=='observed_returning_intact']
    flash=(capture/'nvram'/('asneo' if cfg['neo'] else 'asma3k')/('flashnv' if cfg['neo'] else 'flash')).read_bytes()
    if not cfg['neo']:
        b=bytearray(len(flash));b[::2],b[1::2]=flash[1::2],flash[::2];flash=b
    stubs=[]
    for i in range(0,len(flash)-22,2):
        if flash[i:i+2]!=bytes.fromhex('2e7c') or flash[i+6:i+12]!=bytes.fromhex('2c7c00000000'):continue
        j=i+12
        if flash[j:j+4]==bytes.fromhex('007c2700'):j+=4
        if flash[j:j+2]==bytes.fromhex('4ef9'):
            stubs.append(dict(pc=hx(0x400000+i),new_sp=hx(int.from_bytes(flash[i+2:i+6],'big')),
                              tail_jump=hx(int.from_bytes(flash[j+2:j+6],'big')),
                              evidence='static reset-stack/clear-A6/tail-JMP sequence; not all aliases executed'))
    restart_calls={
        'as3000':[0x402272,0x402348,0x40320a],
        'neo_3_01':[0x401702,0x4017d8,0x4026bc],
        'neo_3_21':[0x401882,0x401958,0x402712],
    }[cfg['variant']]
    for pc in restart_calls:
        off=pc-0x400000
        assert flash[off:off+6]==bytes.fromhex('4eb9')+cfg['restart'].to_bytes(4,'big')
    result=dict(
        variant=cfg['variant'],main_sha256=cfg['main_sha256'],small_sha256=cfg['small_sha256'],
        applets=cfg['applets'],scope=audit['scope'],connection=audit['connection'],
        policy_status='candidate from full-speed host audit; filtered guest-T execution not yet validated',
        unknown_call_policy='trace into; absence from the observed must-enter list is not proof of safety',
        must_trace_into=[edge(c) for c in audit['must_enter_calls']],
        must_trace_into_targets=sorted({hx(c['target']) for c in audit['must_enter_calls']}),
        not_safe_to_step_over=[edge(c) for c in audit['unsafe_step_over_calls']],
        observed_safe_to_step_over=[edge(c) for c in safe],
        static_restart_calls_not_executed=[dict(call_pc=hx(pc),target=hx(cfg['restart']),
            reason='restart resets SP and discards the caller return frame') for pc in restart_calls],
        static_stack_reset_stubs=stubs,
        observed_tail_jumps=[dict(pc=hx(c['pc']),target=hx(c['target']),count=c['count']) for c in audit['jumps']],
        aline_tail_dispatches=[dict(pc=hx(c['pc']),opcode=f'0x{c["opcode"]:04X}',target=hx(c['target']),count=c['count'])
                              for c in audit['aline_dispatches']],
        validation=dict(init_order=audit['init_order'],endpoint=hx(cfg['points']['after_clear']),
            unmatched_returns=0,unresolved_effective_addresses=0,
            return_slot_writes=sum(c['return_slot_writes'] for c in audit['calls']),
            counts=audit['counts']),
    )
    assert result['validation']['return_slot_writes']==0
    (a.output/(cfg['variant']+'.json')).write_text(json.dumps(result,indent=2)+'\n')
    rows.append((cfg['variant'],len(audit['calls']),len(safe),len(audit['must_enter_calls']),audit['counts']))
print(json.dumps(rows,indent=2))
