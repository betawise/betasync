import sys,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[3]/'neotools'))
import usb.core,usb.util
from neotools.device import Device
from neotools.message import Message,send_message
from neotools.util import calculate_data_checksum
r=usb.core.find(idVendor=0x081e,idProduct=0xbd01)
if r is None: raise SystemExit('No device')
d=Device(r); d.init(False)
def query(code,args=[],payload=False):
 d.dialogue_start()
 try:
  m=Message(code,args); p=send_message(d,m)
  print('QUERY',hex(code),'TX',bytes(m.m_data).hex(),'RX',bytes(p.m_data).hex(),flush=True)
  if payload and p.command() in (0x40,0x44,0x4b):
   n=p.argument(1,4)
   if n>4096: raise RuntimeError('Oversize response')
   b=d.read(n) if n else b''
   assert len(b)==n and calculate_data_checksum(b)==p.argument(5,2)
   print('DATA',b.hex(),flush=True)
   if code==4:
    for i in range(0,len(b),132):
     h=b[i:i+132]; print('APPLET',int.from_bytes(h[20:22],'big'),repr(h[24:60]),'ROM_BYTES',int.from_bytes(h[4:8],'big'),flush=True)
 finally:d.dialogue_end()
try:
 query(0, payload=True)
 query(4,[(0,1,4),(7,5,2)],True)
 query(0x1a)
 query(0x0f,[(0,1,4),(0,5,2)])
 query(0x0f,[(0,1,4),(0xa000,5,2)])
finally:
 d.dialogue_end();usb.util.dispose_resources(r)
