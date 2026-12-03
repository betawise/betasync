#!/usr/bin/env python3
"""Physical direct-mode handshake probe; only for idle or known attribute-staging state."""
import argparse
import usb.core
import usb.util
p=argparse.ArgumentParser(description=__doc__);p.add_argument('--hello',action='store_true');p.add_argument('--information',action='store_true');p.add_argument('--alternate',action='store_true');p.add_argument('--drain-reset',action='store_true');args=p.parse_args()
devices=list(usb.core.find(find_all=True,idVendor=0x081e,idProduct=0xbd01))
if len(devices)!=1:raise SystemExit(f'Expected one direct Neo, found {len(devices)}')
dev=devices[0];claimed=False
try:
 cfg=dev.get_active_configuration();interface=cfg[(0,0)]
 ins=[ep for ep in interface if usb.util.endpoint_type(ep.bmAttributes)==2 and usb.util.endpoint_direction(ep.bEndpointAddress)==usb.util.ENDPOINT_IN]
 outs=[ep for ep in interface if usb.util.endpoint_type(ep.bmAttributes)==2 and usb.util.endpoint_direction(ep.bEndpointAddress)==usb.util.ENDPOINT_OUT]
 assert len(ins)==len(outs)==1
 usb.util.claim_interface(dev,interface.bInterfaceNumber);claimed=True
 incoming,outgoing=ins[0],outs[0]
 if args.alternate:
  print('Selecting alternate 0 explicitly',flush=True);dev.set_interface_altsetting(interface=interface.bInterfaceNumber,alternate_setting=0)
 print(f'Claimed interface {interface.bInterfaceNumber}, IN {incoming.bEndpointAddress:02x}/{incoming.wMaxPacketSize}, OUT {outgoing.bEndpointAddress:02x}/{outgoing.wMaxPacketSize}',flush=True)
 def write(data):
  for at in range(0,len(data),outgoing.wMaxPacketSize):
   b=data[at:at+outgoing.wMaxPacketSize];assert outgoing.write(b,timeout=2000)==len(b)
 if args.drain_reset:
  print('Explicit read-only interrupted-staging recovery: transport reset then bounded reply drain',flush=True)
  write(bytes.fromhex('3fff007265736574'))
  for attempt in range(8):
   try:
    b=bytes(incoming.read(incoming.wMaxPacketSize,timeout=150));print('Drained reply:',b.hex(),flush=True)
   except usb.core.USBTimeoutError:break
 if args.hello:
  print('Resetting before protocol negotiation',flush=True);write(bytes.fromhex('3fff007265736574'))
  print('Sending protocol hello 01',flush=True);write(b'\x01');reply=bytes(incoming.read(incoming.wMaxPacketSize,timeout=2000));print('Protocol reply:',reply.hex(),flush=True)
  assert len(reply)==2,'Expected two-byte protocol version'
 print('Sending transport reset',flush=True);write(bytes.fromhex('3fff007265736574'))
 print('Selecting System',flush=True);write(bytes.fromhex('3f53777463680000'))
 reply=bytes(incoming.read(incoming.wMaxPacketSize,timeout=2000));print('System reply:',repr(reply),flush=True)
 assert reply==b'Switched','Unexpected System selection response'
 if args.information:
  print('Requesting firmware information 00',flush=True);write(bytes(8))
  header=bytes(incoming.read(incoming.wMaxPacketSize,timeout=2000));print('Information header:',header.hex(),flush=True)
  assert len(header)==8 and sum(header[:7])%256==header[7],'Header checksum/size'
  assert header[0]==0x40
  count=int.from_bytes(header[1:5],'big');assert count==64
  payload=b''
  while len(payload)<count:payload+=bytes(incoming.read(incoming.wMaxPacketSize,timeout=2000))
  expected=int.from_bytes(header[5:7],'big');actual=sum(payload)%65536
  print(f'Information payload: {len(payload)} bytes; sum16 expected={expected:04x}, actual={actual:04x}',flush=True)
  print('Name:',repr(payload[6:25].split(b'\0')[0]),'revision bytes:',payload[4:6].hex(),flush=True)
  assert actual==expected,'Payload checksum mismatch'
 print('PASS requested read-only probe; no file/settings/flash writes issued')
finally:
 if claimed:usb.util.release_interface(dev,interface.bInterfaceNumber)
 usb.util.dispose_resources(dev)
