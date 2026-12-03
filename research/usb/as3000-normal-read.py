from pathlib import Path
import sys,time,json
sys.path.insert(0,str(Path(__file__).resolve().parents[3] / 'neotools'))
import usb.core,usb.util
from neotools.device import Device
from neotools.message import Message,send_message
from neotools.util import calculate_data_checksum
r=usb.core.find(idVendor=0x081e,idProduct=0xbd04)
if r is None: raise SystemExit('Normal HID device absent')
d=Device(r)
if r.is_kernel_driver_active(0): r.detach_kernel_driver(0)
d.flip_to_comms_mode();usb.util.dispose_resources(r)
end=time.monotonic()+12
while time.monotonic()<end:
 r=usb.core.find(idVendor=0x081e,idProduct=0xbd01)
 if r:break
 time.sleep(.1)
else:raise SystemExit('No direct mode within deadline')
d=Device(r);d.init(False)
def request(code,args=[],payload_codes=()):
 p=send_message(d,Message(code,args)); print('REPLY',hex(code),bytes(p.m_data).hex(),flush=True)
 b=b''
 if p.command() in payload_codes:
  n=p.argument(1,4)
  if n>4096:raise RuntimeError('Oversize block')
  b=d.read(n) if n else b''
  assert len(b)==n and calculate_data_checksum(b)==p.argument(5,2)
 return p,b
try:
 d.dialogue_start();p,b=request(0,payload_codes=(0x40,));print('VERSION',repr(b),flush=True);d.dialogue_end()
 for index in range(0,35,7):
  d.dialogue_start();p,b=request(4,[(index,1,4),(7,5,2)],(0x44,));d.dialogue_end()
  for i in range(0,len(b),132):
   h=b[i:i+132];print('APPLET',hex(int.from_bytes(h[20:22],'big')),repr(h[24:60]),'ROM_BYTES',int.from_bytes(h[4:8],'big'),flush=True)
  if len(b)<924:break
 d.dialogue_start();request(0x1a);d.dialogue_end()
 d.dialogue_start();p,b=request(0xf,[(0,1,4),(0,5,2)])
 if p.command()==0x53:
  print('SYSTEM_LENGTH',p.argument(1,4),flush=True)
  p,b=request(0x10,payload_codes=(0x4d,))
  print('HEADER_FIRST_112',b[:112].hex(),flush=True)
 d.dialogue_end()
finally:
 try:d.dialogue_end()
 finally:usb.util.dispose_resources(r)
