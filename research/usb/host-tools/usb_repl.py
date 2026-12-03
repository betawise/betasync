"""Interactive raw AlphaSmart direct-USB commands: CODE VALUE [HEX_BYTES]."""

import argparse
import shlex
import sys
from usb.core import USBTimeoutError

from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / 'neotools'))

from neotools.util import NeotoolsError


# Names from the local Manager protocol and traced SmallROM paths. An ACK
# describes the firmware response, not independent verification of flash/RAM.
STATUS = {
    0x40: ('DATA', 'version information follows'),
    0x42: ('READY', 'block upload accepted; ready for payload'),
    0x43: ('ACK', 'block received and data checksum accepted; staged, not programmed'),
    0x44: ('DATA', 'applet headers follow'),
    0x45: ('ACK', 'applet removal acknowledged'),
    0x46: ('ACK', 'applet installation setup acknowledged'),
    0x47: ('ACK', 'program-staged-block operation acknowledged; no independent readback'),
    0x48: ('ACK', 'finalization acknowledged; SmallROM requests restart'),
    0x4A: ('ACK', 'baud-rate setting acknowledged'),
    0x4B: ('DATA', 'settings data follows'),
    0x4C: ('ACK', 'applet selection/settings operation acknowledged'),
    0x4D: ('DATA', 'read-block payload follows'),
    0x4E: ('ACK', 'no read-block data available'),
    0x4F: ('ACK', 'erase-applets operation acknowledged'),
    0x50: ('ACK', 'file-write setup acknowledged'),
    0x51: ('ACK', 'file-write completion acknowledged'),
    0x52: ('ACK', 'restart acknowledged; USB may disconnect'),
    0x53: ('ACK', 'read operation prepared; value is transfer length'),
    0x54: ('ACK', 'segment map cleared; no flash erase'),
    0x55: ('ACK', 'segment setup/erase operation acknowledged; zero length skips erase'),
    0x56: ('ACK', 'SmallROM updater mode acknowledged'),
    0x57: ('ACK', 'command 19 acknowledged; meaning depends on firmware'),
    0x58: ('INFO', 'available space: value=flash bytes, arg=RAM units of 256 bytes'),
    0x59: ('INFO', 'used space: value=RAM bytes, arg=file count'),
    0x5A: ('ACK', 'file attributes response'),
    0x5B: ('ACK', 'file-attribute setup acknowledged'),
    0x5C: ('ACK', 'file-attribute commit acknowledged'),
    0x82: ('ERROR', 'SmallROM segment table full (four segments)'),
    0x86: ('ERROR', 'invalid baud rate'),
    0x87: ('ERROR', 'device error; details not established'),
    0x8A: ('ERROR', 'invalid or unrecognized applet'),
    0x8C: ('ERROR', 'SmallROM erase/program/segment operation failed; cause not uniquely identified'),
    0x8E: ('ERROR', 'SmallROM uploaded-data checksum mismatch'),
    0x8F: ('ERROR', 'protocol error: invalid command or header checksum'),
    0x90: ('ERROR', 'parameter/operation error; value contains error number'),
    0x91: ('ERROR', 'out of memory'),
    0x92: ('ERROR', 'command unsupported in SmallROM'),
    0x94: ('ERROR', 'device error; details not established'),
}

EXPECTED = {0x00: 0x40, 0x02: 0x42, 0x07: 0x48, 0x08: 0x52,
            0x0B: 0x47, 0x16: 0x54, 0x17: 0x55, 0x18: 0x56, 0x19: 0x57}


HELP = """CODE VALUE [HEX_BYTES] [--arg HEX16] [--dump FILE]
  All numbers are hex, with optional 0x prefix. Payload may contain spaces.
  --arg sets header bytes 5..6 (default 0000; payload sum16 for code 02).
  02 requires VALUE to equal payload length; waits for 42, sends bytes, reads 43.
  Other payloads are sent after a valid non-error first reply.
  17 with --dump FILE saves raw response packets to FILE (overwritten),
  ending on a short packet or 1 second idle; includes the first response packet.
  With --dump, a 17 payload is sent after the first packet, without header validation.
  Replies include decoded status; ACK means firmware acknowledgment, not readback.
Examples:
  18 0                         query/enter SmallROM
  16 0                         clear segment map
  17 410000 --arg 0000          zero-length segment at flash 00410000 (no erase)
  17 410000 --dump /tmp/bytes.bin  capture raw response bytes
  02 4 4e 71 4e 75             stage four bytes, calculate checksum
  0b 0                         program staged bytes
  17 410000 --arg 0001          map 1 KiB AND ERASE containing sector
  08 0                         request device restart (reply 52; USB may disconnect)
help, quit, exit; Ctrl-D exits. Ctrl-C during a transfer exits without retry.
No automatic segment setup, erase, program, restart, or command retries.
"""


def number(value, bits):
    try:
        result = int(value, 16)
    except ValueError:
        raise ValueError('invalid hex number: ' + value)
    if not 0 <= result < 1 << bits:
        raise ValueError('{} must fit in {} bits'.format(value, bits))
    return result


def parse_command(line):
    tokens = shlex.split(line)
    arg = None
    if '--arg' in tokens:
        index = tokens.index('--arg')
        if index + 1 == len(tokens):
            raise ValueError('--arg needs a 16-bit hex value')
        arg = number(tokens[index + 1], 16)
        del tokens[index:index + 2]
    if len(tokens) < 2:
        raise ValueError('expected CODE VALUE [HEX_BYTES] [--arg HEX16]')
    code, value = number(tokens[0], 8), number(tokens[1], 32)
    try:
        payload = bytes.fromhex(' '.join(tokens[2:]))
    except ValueError:
        raise ValueError('payload must contain hex byte pairs')
    if code == 0x02:
        if not payload or len(payload) != value:
            raise ValueError('02 needs a nonempty payload of exactly VALUE bytes')
        if value > 2048:
            raise ValueError('02 payload exceeds the 2048-byte staging allocation')
    if arg is None:
        arg = sum(payload) & 65535 if code == 0x02 else 0
    prefix = bytes([code]) + value.to_bytes(4, 'big') + arg.to_bytes(2, 'big')
    return prefix + bytes([sum(prefix) & 255]), payload


def show(label, data, output):
    output('{} ({}): {}'.format(label, len(data), ' '.join('{:02x}'.format(b) for b in data)))


def parse_repl_command(line):
    tokens = shlex.split(line)
    dump_path = None
    if '--dump' in tokens:
        index = tokens.index('--dump')
        if index + 1 == len(tokens) or tokens[index + 1].startswith('--'):
            raise ValueError('--dump needs a file name')
        dump_path = tokens[index + 1]
        if not dump_path:
            raise ValueError('--dump needs a file name')
        del tokens[index:index + 2]
    header, payload = parse_command(shlex.join(tokens))
    if dump_path is not None and header[0] != 0x17:
        raise ValueError('--dump is supported only for command 17')
    return header, payload, dump_path


def read_header(device, timeout, output, expected=None, reply=None):
    if reply is None:
        reply = bytes(device.read(8, timeout=timeout))
    show('RX', reply, output)
    if len(reply) != 8 or sum(reply[:7]) & 255 != reply[7]:
        raise NeotoolsError('invalid response length/checksum; session stopped')
    output('  code={:02x} value={:08x} arg={:04x}'.format(
        reply[0], int.from_bytes(reply[1:5], 'big'), int.from_bytes(reply[5:7], 'big')))
    kind, meaning = STATUS.get(reply[0], ('UNKNOWN', 'unrecognized response; inspect raw fields'))
    output('  {}: {}'.format(kind, meaning))
    if reply[0] == 0x90:
        output('  error number (signed 32-bit): {}'.format(int.from_bytes(reply[1:5], 'big', signed=True)))
    if expected is not None and reply[0] != expected and kind != 'ERROR':
        output('  Unexpected response: expected {:02x} for this request/phase.'.format(expected))
    return reply


def dump_response(device, timeout, output, path, payload=b''):
    # Keep the first read's normal command timeout; subsequent reads end on idle.
    count = 0
    with Path(path).open('wb') as stream:
        try:
            packet = bytes(device.read(8, timeout=timeout))
            while True:
                stream.write(packet)
                stream.flush()
                count += len(packet)
                if payload:
                    show('TX data', payload, output)
                    device.write(payload, timeout=timeout)
                    payload = b''
                    packet = bytes(device.read(8, timeout=timeout))
                    continue
                if len(packet) != 8:
                    break
                try:
                    packet = bytes(device.read(8, timeout=min(timeout, 1000)))
                except USBTimeoutError:
                    break
        finally:
            output('Saved {} response bytes to {}'.format(count, path))


def exchange(device, header, payload, timeout=30000, output=print, dump_path=None):
    show('TX', header, output)
    device.write(header, timeout=timeout)
    if header[0] == 0x17 and dump_path is not None:
        dump_response(device, timeout, output, dump_path, payload)
        return
    reply = read_header(device, timeout, output, EXPECTED.get(header[0]))
    if payload:
        if reply[0] >= 0x80 or (header[0] == 0x02 and reply[0] != 0x42):
            output('Payload not sent: device did not accept the request.')
            return
        show('TX data', payload, output)
        device.write(payload, timeout=timeout)
        reply = read_header(device, timeout, output, 0x43 if header[0] == 0x02 else None)
        if header[0] == 0x02 and reply[0] != 0x43:
            output('Staging did not complete successfully.')
    elif reply[0] in (0x40, 0x44, 0x4B, 0x4D):
        length = int.from_bytes(reply[1:5], 'big')
        if length > 65536:
            raise NeotoolsError('reply payload exceeds 64 KiB; session stopped')
        data = bytes(device.read(length, timeout=timeout)) if length else b''
        show('RX data', data, output)
        if len(data) != length or sum(data) & 65535 != int.from_bytes(reply[5:7], 'big'):
            raise NeotoolsError('response payload length/checksum mismatch; session stopped')


def repl(device, timeout=30000, input_fn=input, output=print):
    output(HELP)
    while True:
        try:
            line = input_fn('usb> ').strip()
        except EOFError:
            return
        if not line:
            continue
        if line.lower() in ('quit', 'exit'):
            return
        if line.lower() in ('help', '?'):
            output(HELP)
            continue
        try:
            header, payload, dump_path = parse_repl_command(line)
        except ValueError as exc:
            output('Input error: ' + str(exc))
            continue
        exchange(device, header, payload, timeout, output, dump_path=dump_path)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--timeout', type=int, default=30000, help='USB transfer timeout in ms')
    parser.add_argument('--no-bootstrap', action='store_true',
                        help='skip reset/System selection and keep current protocol state')
    args = parser.parse_args(argv)
    if args.timeout <= 0:
        parser.error('--timeout must be positive')
    import usb.core
    import usb.util
    from neotools.device import COM_PRODUCT_ID, VENDOR_ID, Device

    raw = None
    claimed = False
    try:
        devices = list(usb.core.find(find_all=True, idVendor=VENDOR_ID, idProduct=COM_PRODUCT_ID))
        if len(devices) != 1:
            raise NeotoolsError('expected exactly one AlphaSmart already in direct USB mode (081e:bd01)')
        raw = devices[0]
        device = Device(raw)
        device.init(flip_to_comms=False)
        usb.util.claim_interface(raw, 0)
        claimed = True
        if not args.no_bootstrap:
            for data in (b'?\xff\x00reset', b'?Swtch\x00\x00'):
                show('TX bootstrap', data, print)
                device.write(data, timeout=args.timeout)
            response = bytes(device.read(8, timeout=args.timeout))
            show('RX bootstrap', response, print)
            if response != b'Switched':
                raise NeotoolsError('System/updater selection failed')
        repl(device, args.timeout)
        return 0
    except KeyboardInterrupt:
        print('\nStopped without retry or reset.')
        return 130
    except (NeotoolsError, usb.core.USBError) as exc:
        print('Error: {}. Session stopped without retry or reset.'.format(exc), file=sys.stderr)
        return 1
    finally:
        if raw is not None:
            try:
                if claimed:
                    usb.util.release_interface(raw, 0)
            finally:
                usb.util.dispose_resources(raw)


if __name__ == '__main__':
    sys.exit(main())
