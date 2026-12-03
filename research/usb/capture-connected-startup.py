#!/usr/bin/env python3
"""Disposable connected startup capture; host debugger trace, guest T disabled.

All ROM identities are pinned by rom-inventory.json and run-trace-bridge-probe.py.
AS3000 uses the local PDIUSBD11 host transport. Neo uses explicit PF6/PF7/PG1
board inputs for a USB cable with alternate cables absent; this captures the
pre-reconnect firmware path without claiming Neo USB controller enumeration.
Raw traces live only in the requested empty output directory.
"""
import argparse, ast, hashlib, json, os
from pathlib import Path
import shutil, socket, struct, subprocess, threading, time
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[2]
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('output',type=Path)
p.add_argument('--variant',choices=['as3000','neo_3_01','neo_3_21'],required=True)
p.add_argument('--call-audit',action='store_true',help='record calls/returns/SP transitions without instruction-loop suppression')
p.add_argument('--applets',type=Path,default=Path('/tmp/applets'))
a=p.parse_args();out=a.output.resolve();out.mkdir(parents=True,exist_ok=True)
assert not any(out.iterdir()), 'Use an empty disposable directory'
# Share the reviewed profile literals without executing the regression runner.
tree=ast.parse((HERE/'run-trace-bridge-probe.py').read_text())
node=next(n for n in tree.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='profiles' for t in n.targets))
def profile_literal(value):
 if isinstance(value,ast.BinOp) and isinstance(value.op,ast.Add):
  return profile_literal(value.left)+profile_literal(value.right)
 return ast.literal_eval(value)
profiles=[{kw.arg: profile_literal(kw.value) for kw in item.keywords}
          for item in node.value.elts]
inv=json.loads((ROOT/'betawise/research/abi-audit/rom-inventory.json').read_text())
i=next(i for i,r in enumerate(inv) if r['name']==a.variant);r=inv[i];pr=profiles[i]
system=(ROOT/r['path']).read_bytes();small=(ROOT/pr['small']).read_bytes()
assert hashlib.sha256(system).hexdigest()==r['sha256']
assert hashlib.sha256(small).hexdigest()==pr['small_sha']
base=r['base'];driver=pr['driver'];neo=driver=='asneo'
roms=out/'roms'/driver;nv=out/'nvram'/driver;cfg=out/'cfg'
for d in (roms,nv,cfg):d.mkdir(parents=True)
flash=bytearray(b'\xff'*(0x400000 if neo else 0x100000));flash[:len(small)]=small
cursor=0
for pos in range(0x50,0x70,8):
 address=int.from_bytes(system[pos:pos+4],'big');size=int.from_bytes(system[pos+4:pos+8],'big')
 if not address and not size:break
 extent=(size+1023)&~1023 if i==2 else size
 flash[address-0x400000:address-0x400000+extent]=system[cursor:cursor+extent];cursor+=extent
applets=[];offset=0x70000 if i==2 else 0x8000
for name in ('DebugTool','MicroPython','AlphaWordPlus'):
 image=(a.applets/(name+'.OS3KApp')).read_bytes()
 assert image[:4]==bytes.fromhex('c0ffeead') and len(image)==int.from_bytes(image[4:8],'big')
 assert image[-4:]==bytes.fromhex('cafefeed')
 flash[offset:offset+len(image)]=image
 applets.append(dict(name=name,entry=0x400000+offset+int.from_bytes(image[0x84:0x88],'big'),sha256=hashlib.sha256(image).hexdigest()))
 offset+=len(image)
if neo:
 for name in ('os3kneorom.os3kos','smallos3kneorom.os3kos'):shutil.copyfile(ROOT/'Ghidra/Alphasmart Neo/SmartApplets'/name,roms/name)
 (nv/'flashnv').write_bytes(flash)
 (cfg/'asneo.cfg').write_text('<mameconfig version="10"><system name="asneo"><input><port tag=":NOR_PROFILE" type="CONFIG" mask="1" defvalue="0" value="1" /></input></system></mameconfig>')
 exe=ROOT/'mame/neodiag'
else:
 (roms/'smallos3krom.os3kos').write_bytes(small);(roms/'os3krom.os3kos').write_bytes(system)
 swapped=bytearray(len(flash));swapped[::2],swapped[1::2]=flash[1::2],flash[::2];(nv/'flash').write_bytes(swapped)
 exe=ROOT/'mame-usb/asma3k'
late=pr['hook']-base;mode=int.from_bytes(system[late+2:late+6],'big')
clear=[j for j in range(0,late-2,2) if system[j:j+6]==b'\x42\x39'+mode.to_bytes(4,'big')];assert len(clear)==1
hook=base+clear[0]+6
# Main initialization cookie gates MSG_INIT on warm restart.
cookies=[int.from_bytes(system[j+4:j+6],'big') for j in range(0,len(system)-6,2) if system[j:j+4]==bytes.fromhex('31fc2675')]
# Actual compiler encoding is MOVE.W #2675,abs.w (31fc), or abs.l (33fc).
if not cookies:
 cookies=[int.from_bytes(system[j+4:j+8],'big') for j in range(0,len(system)-8,2) if system[j:j+4]==bytes.fromhex('33fc2675')]
cookies=sorted(set(cookies));assert len(cookies)==1,cookies
points=dict(main_entry=base+(0x82 if i==2 else 0x7a),interrupt_init=pr['stop'],usb_entry=[0x4cc4be,0x5cc0e2,0x41ca36][i],attach_dispatch=[0x4c7e62,0x5c76b4,0x417d0e][i],events=[0x4c87b8,0x5c801e,0x418794][i],clear=hook-6,after_clear=hook)
manifest=dict(variant=a.variant,main_sha256=r['sha256'],small_sha256=pr['small_sha'],applets=applets,points=points,mode=mode,cookie=cookies[0],restart=pr['restart'],neo=neo,ram_top=int.from_bytes(small[:4],'big')+16)
manifest['call_audit']=a.call_audit
if a.call_audit:
 import importlib.util
 spec=importlib.util.spec_from_file_location('startup_call_sites',HERE/'startup-call-sites.py')
 module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
 manifest['audit_sites']=module.generate(flash,out,pr['restart'],hook)
(out/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
# The AS3000 emulator listens on an explicitly chosen loopback port.
# Neo needs only board-pin fixtures to reach the initial clear, before reconnect.
port=0
errors=[]
def host():
 try:
  deadline=time.monotonic()+20
  while True:
   try:
    connection=socket.create_connection(('127.0.0.1',port),timeout=1)
    break
   except ConnectionRefusedError:
    if time.monotonic()>deadline:raise
    time.sleep(.02)
  with connection:
   deadline=time.monotonic()+220
   while not (out/'ready').exists():
    if (out/'finished').exists():return
    if time.monotonic()>deadline:raise TimeoutError('cold preparation deadline')
    time.sleep(.01)
   connection.sendall(struct.pack('!5I',0x44313150,1,1,0,0))
   reply=b''
   while len(reply)<20:
    part=connection.recv(20-len(reply))
    if not part:raise EOFError('USB attach reply')
    reply+=part
   magic,sequence,status,endpoint,length=struct.unpack('!5I',reply)
   assert (magic,sequence,status,length)==(0x44313150,1,0,0),reply.hex()
   (out/'attached').touch()
   while not (out/'finished').exists():time.sleep(.05)
 except Exception as error:
  errors.append(repr(error))
t=None
if neo:
 (out/'attached').touch()
else:
 with socket.socket() as reserve:
  reserve.bind(('127.0.0.1',0));port=reserve.getsockname()[1]
 t=threading.Thread(target=host,daemon=True);t.start()
(out/'start.cmd').write_text('g\n')
lua='local call_audit='+str(a.call_audit).lower()+'\n'
lua+='local neo='+str(neo).lower()+f'\nlocal restart={pr["restart"]}\nlocal ram_top={manifest["ram_top"]}\nlocal cookie={cookies[0]}\nlocal wait_enter={[0x4c7984,0x5c71d6,0x4176f8][i]}\nlocal wait_exit={[0x4c798e,0x5c71e0,0x417702][i]}\n'
lua+='local points={'+','.join(k+'='+str(v) for k,v in points.items())+'}\n'
lua+='local lcd_module='+json.dumps(str(ROOT/'betawise/tests/mame/asneo/NeoLCD.lua'))+'\n';lua+=(HERE/'capture-connected-startup.lua').read_text();(out/'capture.lua').write_text(lua)
usbargs=[] if neo else ['-usb',f'socket.127.0.0.1:{port}']
cmd=[str(exe),driver,'-rompath',str(out/'roms')+';'+str(ROOT/'mame/roms'),'-nvram_directory',str(out/'nvram'),'-cfg_directory',str(cfg),'-video','none','-sound','none','-nothrottle','-skip_gameinfo',*(['-log'] if a.call_audit else []),'-debug','-debugger','none','-debugscript',str(out/'start.cmd'),'-autoboot_delay','0','-autoboot_script',str(out/'capture.lua'),*usbargs]
try:
 with (out/'mame.log').open('w') as log:
  proc=subprocess.Popen(cmd,cwd=out,stdout=log,stderr=subprocess.STDOUT,env={**os.environ,'SDL_VIDEODRIVER':'dummy'})
  try:proc.wait(timeout=600 if a.call_audit else 240)
  except subprocess.TimeoutExpired:proc.kill();proc.wait();raise
finally:(out/'finished').touch()
if t:t.join(timeout=2)
print((out/'mame.log').read_text(errors='replace')[-9000:])
if errors:raise RuntimeError(errors)
assert (out/'result.json').exists(),'Capture did not reach its endpoint'
if not a.call_audit:
 subprocess.run([str(Path(os.sys.executable)),str(HERE/'summarize-connected-startup.py'),str(out)],check=True)
