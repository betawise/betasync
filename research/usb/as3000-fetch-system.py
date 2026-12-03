"""Read the first two System applet blocks from an already direct-mode AS3000."""
import sys,hashlib,time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[3] / 'neotools'))
import usb.core,usb.util
from neotools.device import Device
from neotools.message import Message,send_message
from neotools.util import calculate_data_checksum
r=usb.core.find(idVendor=0x081e,idProduct=0xbd01);d=Device(r);d.init(False)
try:
 d.dialogue_start();p=send_message(d,Message(15,[(0,1,4),(0,5,2)]),0x53);n=p.argument(1,4)
 assert n==278528
 chunks=[];remaining=min(n,2032);deadline=time.monotonic()+30
 while remaining>0:
  if time.monotonic()>deadline:raise TimeoutError('Header read exceeded 30 seconds')
  p=send_message(d,Message(16,[]),0x4d);k=p.argument(1,4)
  assert 0<k<=1024
  b=d.read(k);assert len(b)==k and calculate_data_checksum(b)==p.argument(5,2), (len(b),k,calculate_data_checksum(b),p.argument(5,2))
  chunks.append(b);remaining-=k
 b=b''.join(chunks);Path('/tmp/as3000-system-header-readback.bin').write_bytes(b)
 print('TOTAL',len(b),'SHA256',hashlib.sha256(b).hexdigest())
 print('FIRST_132',b[:132].hex())
finally:
 try:d.dialogue_end()
 finally:usb.util.dispose_resources(r)
