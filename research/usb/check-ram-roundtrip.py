#!/usr/bin/env python3
"""Actual AS3000 firmware upload/readback -> chord/password -> USB RAM dump.

Source files remain local. All device state/captures are disposable. This uses
neotools' file protocol against the emulator, never USB discovery or hardware.
"""
from pathlib import Path
import argparse
import asyncio
import hashlib
import importlib.util
import json
import os
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('sources', type=Path)
parser.add_argument('--report', type=Path)
parser.add_argument('--checkpoint', type=Path, help='Temporary verified emulator seed for debugging, not a user session')
parser.add_argument('--seed', type=Path, help='Reuse a seed produced by --checkpoint')
args = parser.parse_args()
# Force the reviewed workspace codec/protocol rather than the installed CLI.
sys.path.insert(0, str(ROOT / 'neotools'))
from neotools.text_file import import_text_to_as3000, UNICODE_TO_NEO
from neotools import file as files
from neotools.device import Device
from neotools.message import Message, MessageConst, send_message
import shutil

sources = []
for path in sorted(args.sources.glob('*.txt')):
    text = path.read_text(encoding='utf-8-sig').replace('\r\n', '\n').replace('\r', '\n')
    assert 1 <= len(path.stem) <= 15 and path.stem.isascii(), path.name
    # Expected plain bytes are derived from source characters, not the encoder
    # output or a dump. Independent literal/ROM cases test the repertoire path.
    plain = bytes(13 if c=='\n' else 9 if c=='\t' else UNICODE_TO_NEO[ord(c)] for c in text)
    sources.append(dict(name=path.stem, source=path.name, sourceBytes=path.stat().st_size,
        sourceSHA256=hashlib.sha256(path.read_bytes()).hexdigest(), text=text,
        payload=import_text_to_as3000(text), plain=plain, ascii=all(ord(c)<128 for c in text)))
assert sources and any(r['name']=='File 3' for r in sources)
roms = ROOT / 'mame/roms/asma3k'
images = {}
for name, digest in (
    ('os3krom.os3kos','732dca63399d883071ce41cc07ad352fa19c506b7b8c307ace16d5c53e6f8708'),
    ('smallos3krom.os3kos','479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874'),
    ('alphawordplus.os3kapp','22fc6a9b7ab96b332965074d81e88a61574c82bd118cd0a5122ff17eda348515')):
    images[name]=(roms/name).read_bytes()
    assert hashlib.sha256(images[name]).hexdigest()==digest
spec=importlib.util.spec_from_file_location('roundtrip_usb',ROOT/'mame-usb/scripts/alphasmart/usbip.py')
bridge=importlib.util.module_from_spec(spec);spec.loader.exec_module(bridge)
spec=importlib.util.spec_from_file_location('roundtrip_payload',HERE/'build-ram-dump.py')
builder=importlib.util.module_from_spec(spec);spec.loader.exec_module(builder)

with tempfile.TemporaryDirectory(prefix='as3000-ram-roundtrip-') as directory:
    work=Path(directory);nv=work/'nvram/asma3k';nv.mkdir(parents=True)
    stage={'phase':'boot','dumpBytes':0}
    system,small,alpha=images.values()
    flash=bytearray(b'\xff'*0x100000)
    flash[:len(small)]=small;flash[0xc0000:]=system[:0x40000]
    flash[0x4000:0x7bf0]=system[0x40000:];flash[0x8000:0x8000+len(alpha)]=alpha
    if sys.byteorder=='little':flash[::2],flash[1::2]=flash[1::2],flash[::2]
    (nv/'flash').write_bytes(flash)
    payload=builder.build_payload(work)
    (work/'payload.bin').write_bytes(payload)
    if args.seed:
        seed_rows=json.loads((args.seed/'slots.json').read_text())
        for row in sources:
            info=seed_rows[row['source']]
            assert info['sha256']==row['sourceSHA256'],'seed/source mismatch'
            row['slot']=info['slot']
        shutil.copyfile(args.seed/'before-reset.ram',work/'seed.ram')
    prefix=next(r['text'].splitlines()[0][:16] for r in sources if r['name']=='File 3')
    (work/'probe.lua').write_text('local seed_only='+str(bool(args.seed)).lower()+'\nlocal file3_prefix='+json.dumps(prefix)+'\n'+(HERE/'ram-roundtrip.lua').read_text())
    (work/'start.cmd').write_text('g\n')
    done=threading.Event();errors=[]
    with socket.socket() as reserve:reserve.bind(('127.0.0.1',0));port=reserve.getsockname()[1]
    async def host_async():
        async def until(predicate,label,seconds=180):
            deadline=time.monotonic()+seconds
            while not predicate():
                assert not done.is_set(),'emulator exited before '+label
                assert time.monotonic()<deadline,label+' deadline'
                await asyncio.to_thread(done.wait,.01)
        async def connect():
            deadline=time.monotonic()+30
            while True:
                try:return await asyncio.open_connection('127.0.0.1',port)
                except ConnectionRefusedError:
                    assert time.monotonic()<deadline,'socket deadline'
                    await asyncio.to_thread(done.wait,.01)
        async def stable_controller(chip, duration, enabled=False):
            deadline=time.monotonic()+15
            since=None
            while time.monotonic()<deadline:
                state=await chip.state()
                if state[1] and (not enabled or state[3]&0x80):
                    if since is None: since=time.monotonic()
                    if time.monotonic()-since>=duration:return
                else:since=None
                await asyncio.to_thread(done.wait,.001)
            raise TimeoutError('USB controller stable-state deadline')
        async def enumerate_device(chip):
            await stable_controller(chip,.1)
            await chip.request(2);await chip.ready()
            await stable_controller(chip,.02,enabled=True)
            await chip.control(struct.pack('<BBHHH',0,5,1,0,0))
            export=bridge.Export(chip)
            export.device=await chip.descriptor(1,18)
            first=await chip.descriptor(2,9)
            export.config=await chip.descriptor(2,int.from_bytes(first[2:4],'little'))
            return export
        def endpoints(export):
            result={};offset=0
            while offset<len(export.config):
                n=export.config[offset];assert n>=2
                d=export.config[offset:offset+n]
                if d[1]==5 and d[3]&3==2:result[bool(d[2]&0x80)]=d[2]&15
                offset+=n
            assert set(result)=={False,True}
            return result
        if not args.seed:
            await until(lambda:(work/'load-ready').exists(),'native boot')
            stage['phase']='normal USB enumeration'
            reader,writer=await connect();chip=bridge.Chip(reader,writer)
            await chip.request(1)
            export=await enumerate_device(chip)
            assert int.from_bytes(export.device[10:12],'little')==0xbd04
            # Native HID report transition, sequenced by controller state rather
            # than the bridge CLI's fixed connect/configuration debounce sleeps.
            async with asyncio.timeout(30):
                await chip.control(struct.pack('<BBHHH',0,9,1,0,0))
                for value in range(0xe0,0xe5):
                    await chip.control(struct.pack('<BBHHH',0x20,9,0x200,1,1),bytes([value]))
                while (await chip.state())[1]:
                    await asyncio.to_thread(done.wait,.001)
                export=await enumerate_device(chip)
                assert export.device[8:12]==bytes.fromhex('1e0801bd')
                await chip.control(struct.pack('<BBHHH',0,9,1,0,0))
                ep=endpoints(export)
                await stable_controller(chip,.1,enabled=True)
                await export.bulk(0,ep[False],b'\x01',1)
                assert await export.bulk(1,ep[True],b'',8)==b'\x02\x20'
            loop=asyncio.get_running_loop()
            class Adapter(Device):
                def __init__(self):pass
                def write(self,message,timeout=None):
                    data=bytes(message)
                    return asyncio.run_coroutine_threadsafe(export.bulk(0,ep[False],data,len(data)),loop).result(30)
                def read(self,length,timeout=None):
                    return asyncio.run_coroutine_threadsafe(export.bulk(1,ep[True],b'',length),loop).result(30)
            def upload():
                device=Adapter()
                for row in sources:
                    device.dialogue_start()
                    attrs=files.get_file_by_name_or_space(device,0xa000,row['name'])
                    if attrs is None:
                        files.create_file(device,row['name'],'',row['payload'],0xa000)
                    else:
                        files.raw_write_file(device,row['payload'],0xa000,attrs.file_index,True)
                    device.dialogue_start()
                    attrs=files.get_file_by_name_or_space(device,0xa000,row['name'])
                    assert attrs is not None,'created file missing'
                    raw=files.raw_read_file(device,0xa000,attrs,True)
                    assert raw==row['payload'],'normal USB raw readback mismatch: '+row['name']
                    row['slot']=attrs.file_index
                    device.dialogue_end()
                    print('PASS upload and checksum-verified raw readback: '+row['source'],flush=True)
            stage['phase']='upload and raw readback'
            await asyncio.to_thread(upload)
            (work/'loaded').touch();await chip.request(6);(work/'detached').touch()
            writer.close();await writer.wait_closed()
        stage['phase']='chord and password'
        await until(lambda:(work/'smallrom-ready').exists(),'native chord/password')
        if args.checkpoint:
            args.checkpoint.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(work/'before-reset.ram',args.checkpoint/'before-reset.ram')
            (args.checkpoint/'slots.json').write_text(json.dumps({r['source']:{'sha256':r['sourceSHA256'],'slot':r['slot']}for r in sources}))
            print('Saved disposable verified seed',flush=True)
        reader,writer=await connect();chip=bridge.Chip(reader,writer)
        await chip.request(7)
        await until(lambda:(work/'usb-initialized').exists(),'SmallROM initialization')
        stage['phase']='SmallROM USB enumeration'
        export=await enumerate_device(chip)
        assert export.device[8:12]==bytes.fromhex('1e0801bd')
        await chip.control(struct.pack('<BBHHH',0,9,1,0,0));ep=endpoints(export)
        async def send(data):await export.bulk(0,ep[False],data,len(data))
        async def receive():return await export.bulk(1,ep[True],b'',8)
        def frame(command,value=0,extra=0):
            raw=bytes([command])+value.to_bytes(4,'big')+extra.to_bytes(2,'big')
            return raw+bytes([sum(raw)&255])
        await send(b'?\xff\0reset');await send(b'?Swtch\0\0');assert await receive()==b'Switched'
        stage['phase']='RAM payload upload'
        await send(frame(2,len(payload),sum(payload)&65535));assert await receive()==frame(0x42)
        await send(payload);assert await receive()==frame(0x43)
        (work/'payload-probe').touch()
        await until(lambda:(work/'payload-probed').exists(),'payload RAM observation')
        uploaded=(work/'payload-uploaded.ram').read_bytes()
        assert uploaded[:len(payload)]==payload, 'payload was not received at RAM zero; receive pointer='+hex(int.from_bytes(uploaded[0x1458:0x145c],'big'))
        stage['phase']='RAM dump trigger'
        await send(frame(0x17,0x30000000,1))
        print('PASS production payload upload/trigger; receiving RAM',flush=True)
        ram=bytearray()
        async with asyncio.timeout(240):
            while len(ram)<0x40000:
                packet=await receive();assert packet and len(ram)+len(packet)<=0x40000
                if not ram:
                    stage['firstPacket']=packet.hex()
                    assert packet==bytes.fromhex('0004000052414d44'),'expected RAMD first packet, got '+packet.hex()
                ram.extend(packet);stage['dumpBytes']=len(ram)
                if len(ram)%32768==0:print('RAM '+str(len(ram))+' / 262144 bytes',flush=True)
        assert ram[:8]==bytes.fromhex('0004000052414d44')
        (work/'dump.bin').write_bytes(ram);(work/'dump-complete').touch()
        await asyncio.to_thread(done.wait,30)
        writer.close();await writer.wait_closed()
    def host():
        try:asyncio.run(host_async())
        except Exception as error:
            detail={'error':repr(error),**stage};errors.append(detail);(work/'host-error').write_text(json.dumps(detail))
    thread=threading.Thread(target=host,daemon=True);thread.start()
    with (work/'mame.log').open('w') as log:
        result=subprocess.run([str(ROOT/'mame-usb/asma3k'),'asma3k','-rompath',str(ROOT/'mame/roms'),
            '-nvram_directory',str(work/'nvram'),'-cfg_directory',str(work/'cfg'),'-video','none','-sound','none',
            '-nothrottle','-usb',f'socket.127.0.0.1:{port}','-debug','-debugger','none','-debugscript',str(work/'start.cmd'),
            '-autoboot_delay','0','-autoboot_script',str(work/'probe.lua'),'-seconds_to_run','10000'],
            cwd=work,env={**os.environ,'SDL_VIDEODRIVER':'dummy'},stdout=log,stderr=subprocess.STDOUT,timeout=600)
    done.set();thread.join(timeout=2)
    log=(work/'mame.log').read_text(errors='replace')
    assert not errors, (errors,log[-2500:])
    assert result.returncode==0 and 'PASS AS3000 upload/capture round trip' in log and 'FAIL round trip' not in log,log[-2500:]
    assert (nv/'flash').read_bytes()==flash,'flash changed'
    manifest=[{k:(v.hex() if isinstance(v,bytes) else v) for k,v in row.items() if k!='payload'} for row in sources]
    (work/'expected.json').write_text(json.dumps(manifest))
    validation=subprocess.run(['node',str(HERE/'validate-ram-roundtrip.mjs'),str(work/'dump.bin'),str(work/'before-reset.ram'),str(work/'expected.json')],capture_output=True,text=True)
    assert validation.returncode==0,validation.stderr
    report=json.loads(validation.stdout)
    report['loadPath']='verified disposable checkpoint' if args.seed else 'fresh normal USB upload and exact raw readback'
    report['hardwareFixture']='Command-driven Intel NOR identification (89998999); ROM and production dump code unchanged'
    report['dumpSHA256']=hashlib.sha256((work/'dump.bin').read_bytes()).hexdigest()
    print(json.dumps(report,indent=2))
    if args.report:args.report.write_text(json.dumps(report,indent=2)+'\n')
    print('PASS: actual USB upload/readback, power-on chord/password, production RAM dumper and independent recovery checks; temporary state removed')
