#!/usr/bin/env python3
"""JSON/stdio PyUSB adapter for BetaSync's production WebUSB transport tests.
Read-only by default. Optional scratch-index gate permits only 40-byte attribute
transactions on that one disposable AlphaWord index; no content/flash writes.
"""
import argparse
import json
import sys
import usb.core
import usb.util
p=argparse.ArgumentParser(description=__doc__);p.add_argument('--scratch-index',type=int);p.add_argument('--disposable-index',type=int);args=p.parse_args()
if args.disposable_index not in [None,8]:p.error('Only the explicitly designated disposable File 8 index is supported')
devices=list(usb.core.find(find_all=True,idVendor=0x081e,idProduct=0xbd01))
if len(devices)!=1:raise SystemExit('Expected exactly one direct-mode AlphaSmart')
dev=devices[0];claimed=None;pending=bytearray();pending_count=0;staged_index=None;validated=False
attribute_request=None;attribute_stage=0;attribute_buffer=bytearray();disposable_before=None
cfg=dev.get_active_configuration();interface=cfg[(0,0)]
endpoints=[dict(endpointNumber=e.bEndpointAddress&15,direction='in' if e.bEndpointAddress&128 else 'out',type='bulk',packetSize=e.wMaxPacketSize) for e in interface if usb.util.endpoint_type(e.bmAttributes)==2]
meta=dict(configurationValue=cfg.bConfigurationValue,interfaces=[dict(interfaceNumber=interface.bInterfaceNumber,alternates=[dict(alternateSetting=interface.bAlternateSetting,interfaceClass=interface.bInterfaceClass,interfaceSubclass=interface.bInterfaceSubClass,interfaceProtocol=interface.bInterfaceProtocol,endpoints=endpoints)])])
meta['interfaces'][0]['alternate']=meta['interfaces'][0]['alternates'][0]
print(json.dumps(dict(ready=True,configuration=meta)),flush=True)
def checked_write(b):
 global pending,pending_count,staged_index,validated,attribute_request,attribute_stage,attribute_buffer
 if pending_count:
  if len(b)>pending_count:raise ValueError('Payload overrun')
  pending.extend(b);pending_count-=len(b)
  if not pending_count:
   data=bytes(pending)
   name=data[:16].split(b'\0')[0]
   if staged_index==args.disposable_index:
    if disposable_before is None:raise ValueError('Disposable original attributes were not read')
    def string(b):return b.split(b'\0')[0]
    if len(data)!=40 or string(data[:16])!=string(disposable_before[:16]) or string(data[16:23])!=string(disposable_before[16:23]) or data[24:36]!=disposable_before[24:36] or int.from_bytes(data[36:38],'big') not in [255,39]:
     raise ValueError('Disposable file may only be unbound or restored to its original binding')
   elif len(data)!=40 or not name.startswith(b'BS Test') or b'\0' not in data[:16] or data[16]!=0 or int.from_bytes(data[24:28],'big')!=512 or int.from_bytes(data[28:32],'big')!=0 or int.from_bytes(data[32:36],'big') not in [4,6] or int.from_bytes(data[36:38],'big') not in [255,45,44,4,15,14,10,1,39]:
    raise ValueError('Refused attributes outside the empty disposable BS Test document contract')
   validated=True
 elif b==b'\x01':pass
 elif b in [bytes.fromhex('3fff007265736574'),bytes.fromhex('3f53777463680000')]:pass
 else:
  if len(b)!=8 or sum(b[:7])%256!=b[7]:raise ValueError('Refused malformed/unknown request')
  op=b[0];arg=int.from_bytes(b[1:5],'big');extra=int.from_bytes(b[5:7],'big')
  attribute_request=arg if op==0x13 and extra==0xa000 and arg==args.disposable_index else None
  attribute_stage=0;attribute_buffer=bytearray()
  if op in [0,4,15,16,18,19,26,27,28]:pass
  elif args.scratch_index is not None and op==0x1d and arg in [args.scratch_index,args.disposable_index] and extra==0xa000:
   staged_index=arg;validated=False
  elif args.scratch_index is not None and op==2 and arg==40 and staged_index in [args.scratch_index,args.disposable_index]:
   pending=bytearray();pending_count=40;validated=False
  elif args.scratch_index is not None and op==0x1e and arg==staged_index and arg in [args.scratch_index,args.disposable_index] and extra==0xa000 and validated:
   staged_index=None;validated=False
  else:raise ValueError(f'Refused request opcode {op:02x}; this bridge cannot erase, replace content, install applets or edit existing user files')
 endpoint=next(e for e in endpoints if e['direction']=='out')['endpointNumber']
 return dev.write(endpoint,b,timeout=4000)
try:
 for line in sys.stdin:
  request=json.loads(line);identity=request['id']
  try:
   op=request['op']
   if op=='open':result=True
   elif op=='claim':usb.util.claim_interface(dev,request['interface']);claimed=request['interface'];result=True
   elif op=='alternate':dev.set_interface_altsetting(interface=request['interface'],alternate_setting=request['alternate']);result=True
   elif op=='write':result=dict(status='ok',bytesWritten=checked_write(bytes.fromhex(request['hex'])))
   elif op=='read':
    b=bytes(dev.read(request['endpoint']|128,request['length'],timeout=4000));result=dict(status='ok',hex=b.hex())
    if attribute_request is not None:
     if attribute_stage==0:
      if len(b)!=8 or b[0]!=0x5a or int.from_bytes(b[1:5],'big')!=40:raise ValueError('Unexpected disposable attribute response')
      attribute_stage=1
     else:
      attribute_buffer.extend(b)
      if len(attribute_buffer)>=40:
       if len(attribute_buffer)!=40:raise ValueError('Disposable attribute overrun')
       if disposable_before is None:disposable_before=bytes(attribute_buffer)
       attribute_request=None

   elif op=='close':
    if claimed is not None:usb.util.release_interface(dev,claimed);claimed=None
    usb.util.dispose_resources(dev);result=True
   else:raise ValueError('Unknown bridge request')
   print(json.dumps(dict(id=identity,result=result)),flush=True)
  except Exception as error:print(json.dumps(dict(id=identity,error=f'{op}: {type(error).__name__}: {error}')),flush=True)
finally:
 if claimed is not None:usb.util.release_interface(dev,claimed)
 usb.util.dispose_resources(dev)
