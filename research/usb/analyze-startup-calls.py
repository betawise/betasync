#!/usr/bin/env python3
"""Classify executed startup calls using actual SP/return-slot evidence.

Input is --call-audit output. Lists apply only to these reviewed ROMs, applets,
and connected warm continuation. No claim about unexecuted branches.
"""
import argparse
import collections
import json
from pathlib import Path

p=argparse.ArgumentParser(description=__doc__)
p.add_argument('capture',type=Path)
a=p.parse_args();out=a.capture
cfg=json.loads((out/'manifest.json').read_text())
sites={int(k,16):v for k,v in json.loads((out/'call-sites.json').read_text()).items()}
flash=(out/'nvram'/('asneo' if cfg['neo'] else 'asma3k')/('flashnv' if cfg['neo'] else 'flash')).read_bytes()
if not cfg['neo']:
    b=bytearray(len(flash));b[::2],b[1::2]=flash[1::2],flash[::2];flash=b
inventory=json.loads((Path(__file__).resolve().parents[3]/'betawise/research/abi-audit/rom-inventory.json').read_text())
rom=next(r for r in inventory if r['name']==cfg['variant'])
aline_handler={'as3000':0x4d12d4,'neo_3_01':0x5d5320,'neo_3_15':0x426768}[cfg['variant']]
runtime_bytes={}
def read(pc,n):
    if pc in runtime_bytes:
        value,size=runtime_bytes[pc];return value>>(8*(size-n))
    if not 0x400000<=pc<=0x400000+len(flash)-n:raise ValueError(f'unmapped flash {pc:x}')
    return int.from_bytes(flash[pc-0x400000:pc-0x400000+n],'big')
def signed(v,bits):return v-(1<<bits) if v&(1<<(bits-1)) else v
def target(pc,op,regs):
    if op&0xff00==0x6100:
        displacement=signed(op&255,8) if op&255 else signed(read(pc+2,2),16)
        return (pc+2+displacement)&0xffffffff
    mode,reg=(op>>3)&7,op&7
    if mode==2:return regs[reg]
    if mode==5:return (regs[reg]+signed(read(pc+2,2),16))&0xffffffff
    if mode==7 and reg==0:return signed(read(pc+2,2),16)&0xffffffff
    if mode==7 and reg==1:return read(pc+2,4)
    if mode==7 and reg==2:return (pc+2+signed(read(pc+2,2),16))&0xffffffff
    if mode==6 or (mode==7 and reg==3):
        ext=read(pc+2,2)
        if ext&0x100:raise ValueError('unsupported full extension')
        base=regs[reg] if mode==6 else pc+2
        index=(ext>>12)&7
        value=regs[index] if ext&0x8000 else regs[8+index]
        if not ext&0x800:value=signed(value&65535,16)
        return (base+value+signed(ext&255,8))&0xffffffff
    raise ValueError(f'unsupported effective address {op:04x}')

stats={};active=[];contexts=[];slots=collections.defaultdict(list)
resets={};sp_assigns=collections.Counter();unmatched=collections.Counter();unresolved=collections.Counter()
counts=collections.Counter();jumps=collections.Counter();aline_dispatches=collections.Counter();first_init=[];seen_init=set();endpoint=False
native_ancestors=[];exception_events=collections.Counter()
def getstat(kind,pc,dest):
    key=(kind,pc,dest)
    if key not in stats:
        stats[key]=dict(kind=kind,call_pc=pc,target=dest,calls=0,returned=0,abandoned=0,
                        open_at_endpoint=0,return_slot_writes=0,sp_assignment_sites=set(),
                        reasons=set(),return_pc=pc+sites[pc]['length'])
    return stats[key]
def push(kind,pc,dest,sp):
    stat=getstat(kind,pc,dest);stat['calls']+=1
    f=dict(stat=stat,slot=sp-4,caller_sp=sp,ret=stat['return_pc'],initial=set(),native=True)
    active.append(f);slots[f['slot']].append(f)
def remove(f):
    slots[f['slot']].remove(f)
    if not slots[f['slot']]:del slots[f['slot']]
def abandon(frames,reason):
    for f in frames:
        f['stat']['abandoned']+=1;f['stat']['reasons'].add(reason);remove(f)

def executed_events(lines):
    # Exception stack writes precede the handler-entry breakpoint. Buffer bus
    # writes too, so an announced-but-preempted RTS/CALL isn't committed early.
    pending=None;writes=[]
    for raw in lines:
        line=raw.strip()
        prefixes=[(line.find(k),k) for k in ('FLOW ','EXC ','WRITE ') if k in line]
        if not prefixes:continue
        _,prefix=min(prefixes);line=line[line.find(prefix):]
        if prefix=='WRITE ':
            if pending:writes.append(line)
            else:yield line
            continue
        if pending:
            cancel=(prefix=='EXC ' and int(line.split()[1],16)!=aline_handler
                    and int(line.split()[-1],16)==int(pending.split()[1],16))
            if cancel:counts['preempted_debug_events']+=1
            else:yield pending
            yield from writes
            pending=None;writes=[]
        if prefix=='FLOW ':pending=line
        else:yield line
    if pending:yield pending
    yield from writes

with (out/'error.log').open(errors='replace') as log:
 for raw in executed_events(log):
    line=raw.strip()
    # Some device log records lack a newline; locate the explicit audit prefix.
    prefixes=[(line.find(k),k) for k in ('FLOW ','EXC ','WRITE ') if k in line]
    if not prefixes:continue
    _,prefix=min(prefixes);line=line[line.find(prefix):]
    try:v=[int(x,16) for x in line.split()[1:]]
    except ValueError:continue
    if prefix=='WRITE ':
        if len(v)!=5:continue
        address,data,mask,writer,sp=v;counts['stack_writes']+=1
        for slot in (address,address-2):
            for f in list(slots.get(slot,())):
                if not f['native']:continue
                half=address-slot
                expected=(f['ret']>>(16 if half==0 else 0))&65535
                if half not in f['initial'] and data&mask==expected&mask:
                    f['initial'].add(half)
                else:
                    f['stat']['return_slot_writes']+=1
                    f['stat']['reasons'].add(f'return slot written at {writer:08X}')
        continue
    if prefix=='EXC ':
        if len(v)!=4:continue
        handler,sp,sr,pc=v;exception_events[handler]+=1
        if handler!=aline_handler:
            contexts.append((active,sp,handler));active=[]
        continue
    if len(v)not in(20,22):raise AssertionError(('bad FLOW',len(v),line))
    pc,sp,sr=v[:3];regs=v[3:10]+[sp]+v[10:18];top,top2=v[18:20]
    counts['flow_events']+=1
    row=sites[pc]
    if pc<0x400000:
        op,extension=v[20:22]
        kinds=[];length=2
        if op&0xffc0 in(0x4e80,0x4ec0):
            mode,reg=(op>>3)&7,op&7
            length=6 if mode==7 and reg==1 else 4 if mode in(5,6)or mode==7 else 2
            kinds=['call' if op&0xffc0==0x4e80 else 'jump']
        elif op&0xff00==0x6100:kinds=['call'];length=4 if op&255==0 else 2
        elif op in(0x4e75,0x4e73,0x4e77):kinds=[{0x4e75:'rts',0x4e73:'rte',0x4e77:'rtr'}[op]]
        elif op&0xf000==0xa000:kinds=['aline']
        # Make copied worker bytes available to the ordinary EA decoder.
        for address,value,size in ((pc,op,2),(pc+2,extension,4)):
            runtime_bytes[address]=(value,size)
        row.update(op=op,length=length,kinds=kinds)
    else:kinds=row['kinds'];op=row.get('op',read(pc,2))
    init_call={'as3000':0x4c78b6,'neo_3_01':0x5c7108,'neo_3_15':0x41762a}[cfg['variant']]
    if pc==init_call:
        dest=target(pc,op,regs)
        name=next((x['name'] for x in cfg['applets'] if x['entry']==dest),None)
        if name and name not in seen_init:first_init.append(name);seen_init.add(name)
    if 'continuation' in kinds and active and active[-1]['ret']==pc and active[-1]['caller_sp']==sp:
        f=active.pop();f['stat']['returned']+=1;f['stat'].setdefault('opaque_returns',0);f['stat']['opaque_returns']+=1
        f['stat']['reasons'].add('return instruction outside instrumented flash; continuation/SP observed');remove(f)
    if 'endpoint' in kinds:
        endpoint=True
        native_ancestors=[dict(pc=f['stat']['call_pc'],target=f['stat']['target'],kind=f['stat']['kind']) for f in active]
        for f in active:f['stat']['open_at_endpoint']+=1
        break
    if 'sp_assign' in kinds:
        sp_assigns[pc]+=1
        for f in active:f['stat']['sp_assignment_sites'].add(pc)
        if row.get('absolute_sp_reset'):
            new_sp=read(pc+2,4 if op==0x2e7c else 2)
            resets[pc]=dict(pc=pc,new_sp=new_sp,before_sp=sp,events=sp_assigns[pc])
            abandon(active,f'absolute SP reset at {pc:08X} to {new_sp:08X}')
            active=[]
    if 'call' in kinds:
        try:dest=target(pc,op,regs)
        except ValueError as error:dest=None;unresolved[(pc,str(error))]+=1
        push('call',pc,dest,sp)
    if 'aline' in kinds:
        index=(op&0x3fc)//4
        dest=rom['targets'][index] if index<len(rom['targets']) else None
        # Stock A-line dispatch discards its exception frame and tail-enters
        # the native callee. RTS uses the existing JSR caller's return slot.
        aline_dispatches[(pc,op,dest)]+=1
    if 'jump' in kinds:
        try:dest=target(pc,op,regs)
        except ValueError as error:dest=None;unresolved[(pc,str(error))]+=1
        jumps[(pc,dest)]+=1
    if 'rte' in kinds:
        if contexts and sp==contexts[-1][1]:
            abandon(active,f'unwound by exception RTE at {pc:08X}')
            active,_,_=contexts.pop()
    if 'rts' in kinds or 'rtr' in kinds:
        ra=top if 'rts' in kinds else top2
        slot=sp if 'rts' in kinds else sp+2
        match=next((i for i in range(len(active)-1,-1,-1) if active[i]['slot']==slot and active[i]['ret']==ra),None)
        if match is None:
            unmatched[(pc,ra,slot)]+=1
        else:
            abandon(active[match+1:],f'nonlocal return at {pc:08X}')
            f=active[match];f['stat']['returned']+=1;remove(f);active=active[:match]
assert endpoint,'USB clear endpoint not reached'
assert not contexts, 'endpoint reached inside an unfinished exception'
assert not unresolved, unresolved
assert not unmatched, unmatched
assert all(s['calls']==s['returned']+s['abandoned']+s['open_at_endpoint'] for s in stats.values()), 'call accounting imbalance'
assert first_init==['DebugTool','MicroPython','AlphaWordPlus'],first_init
rows=[]
for stat in stats.values():
    row={**stat,'sp_assignment_sites':sorted(stat['sp_assignment_sites']),'reasons':sorted(stat['reasons'])}
    if stat['abandoned'] or stat['return_slot_writes'] or stat.get('opaque_returns') or stat['target'] is None:
        row['classification']='unsafe'
    elif stat['open_at_endpoint']:
        row['classification']='target_ancestor_open_at_cutoff'
    elif stat['returned']==stat['calls']:
        row['classification']='observed_returning_intact'
    else:row['classification']='unresolved'
    rows.append(row)
rows.sort(key=lambda r:(r['kind'],r['call_pc'],r['target'] or 0))
ordinary=[r for r in rows if r['kind']=='call']
must=[r for r in ordinary if r['classification']!='observed_returning_intact']
unsafe=[r for r in ordinary if r['classification']in('unsafe','unresolved')]
result=dict(variant=cfg['variant'],endpoint_reached=endpoint,init_order=first_init,
            connection='Neo GPIO fixture' if cfg['neo'] else 'local PDIUSBD11 attach/reset',
            scope='SmallROM warm continuation through early USB clear; guest T off; exact installed applets',
            counts=dict(counts),ordinary_call_sites=len(ordinary),must_enter_calls=must,
            unsafe_step_over_calls=unsafe,usb_ancestors=native_ancestors,
            sp_resets=list(resets.values()),executed_sp_assignment_sites={f'{pc:08X}':n for pc,n in sp_assigns.items()},
            unresolved_effective_addresses=[dict(pc=pc,reason=why,count=n)for(pc,why),n in unresolved.items()],
            unmatched_returns=[dict(pc=pc,return_pc=ra,sp=sp,count=n)for(pc,ra,sp),n in unmatched.items()],
            exception_entries={f'{pc:08X}':n for pc,n in exception_events.items()},calls=rows,
            aline_dispatches=[dict(pc=pc,opcode=op,target=dest,count=n)for(pc,op,dest),n in sorted(aline_dispatches.items())],
            jumps=[dict(pc=pc,target=dest,count=n)for(pc,dest),n in sorted(jumps.items(),key=lambda item:item[0][0])])
(out/'call-audit.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps({k:v for k,v in result.items() if k not in ('calls','jumps','unmatched_returns')},indent=2))
print('unmatched return sites',len(unmatched),'total',sum(unmatched.values()))
