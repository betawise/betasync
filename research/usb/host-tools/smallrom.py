"""Write one short hex buffer through the stock SmallROM flash updater.

Run with ``python3 betasync/research/usb/host-tools/smallrom.py ADDRESS 'HEX BYTES'``.
This erases the containing flash sector; bytes outside the buffer are lost.
"""

import argparse
import sys

from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / 'neotools'))

from neotools.util import NeotoolsError


def plan_write(address, data):
    """Return the 1 KiB erase-map base and word-aligned staged bytes."""
    if not 0x400000 <= address < 0x600000:
        raise ValueError('address must be in flash (400000..5FFFFF)')
    if address & 1:
        raise ValueError('address must be even (SmallROM programs words)')
    if not data or len(data) > 1024 or len(data) & 1:
        raise ValueError('buffer must contain an even number of bytes, from 2 to 1024')
    base = address & ~1023
    offset = address - base
    if offset + len(data) > 1024:
        raise ValueError('buffer must fit within one aligned 1 KiB window')
    # Map lengths are in KiB. Align the map, rather than erasing 1 KiB
    # starting at the requested address (which could erase an extra sector).
    return base, b'\xff' * offset + data


def receive(device, expected, timeout=1000):
    reply = bytes(device.read(8, timeout=timeout))
    if len(reply) != 8 or sum(reply[:7]) & 255 != reply[7]:
        raise NeotoolsError('invalid response header: ' + reply.hex())
    if reply[0] != expected:
        raise NeotoolsError(
            'expected response {:02X}, received {}'.format(expected, reply.hex()))
    return reply


def request(device, code, expected, value=0, extra=0, timeout=1000):
    header = bytes([code]) + value.to_bytes(4, 'big') + extra.to_bytes(2, 'big')
    device.write(header + bytes([sum(header) & 255]), timeout=timeout)
    return receive(device, expected, timeout)


def write_buffer(device, address, data, timeout=30000):
    """Erase, stage, then program. Never retry a failed erase/program request."""
    base, staged = plan_write(address, data)
    device.write(b'?\xff\x00reset')
    device.write(b'?Swtch\x00\x00')
    if bytes(device.read(8)) != b'Switched':
        raise NeotoolsError('could not select System/updater applet')

    # SmallROM returns unsupported (92) for available-space, whereas normal
    # firmware returns 58. Do not send 18 to normal firmware: it enters updater.
    request(device, 0x1A, 0x92)
    request(device, 0x18, 0x56)
    request(device, 0x16, 0x54)  # Clear the previous segment map.
    request(device, 0x17, 0x55, base, 1, timeout)  # Erases containing sector(s).
    request(device, 0x02, 0x42, len(staged), sum(staged) & 65535)
    device.write(staged, timeout=timeout)
    receive(device, 0x43, timeout)
    request(device, 0x0B, 0x47, timeout=timeout)
    # No 07/08: both request a restart. No implicit retry on an uncertain write.


def hex_address(value):
    try:
        return int(value, 16)
    except ValueError:
        raise argparse.ArgumentTypeError('address must be hexadecimal')


def hex_buffer(value):
    try:
        return bytes.fromhex(value)
    except ValueError:
        raise argparse.ArgumentTypeError('buffer must be hex byte pairs, optionally separated by spaces')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('address', type=hex_address, help='hex flash address, with optional 0x prefix')
    parser.add_argument('buffer', type=hex_buffer, help='hex bytes, e.g. "4e 71 4e 75"')
    parser.add_argument('--dry-run', action='store_true', help='print the plan without accessing USB')
    parser.add_argument('--timeout', type=int, default=30000, help='erase/program timeout in milliseconds')
    args = parser.parse_args(argv)
    try:
        base, staged = plan_write(args.address, args.buffer)
        if args.timeout <= 0:
            raise ValueError('timeout must be positive')
    except ValueError as exc:
        parser.error(str(exc))
    print('ERASE: flash sector containing {:06X}..{:06X}; surrounding bytes are lost.'.format(
        base, base + 1023), flush=True)
    print('WRITE: {} bytes at {:06X} ({} staged bytes including FF prefix).'.format(
        len(args.buffer), args.address, len(staged)), flush=True)
    if args.dry_run:
        return 0

    # Import lazily so --dry-run and argument validation need no USB dependency.
    import usb.core
    import usb.util
    from neotools.device import COM_PRODUCT_ID, VENDOR_ID, Device

    raw = None
    claimed = False
    try:
        devices = list(usb.core.find(find_all=True, idVendor=VENDOR_ID, idProduct=COM_PRODUCT_ID))
        if len(devices) != 1:
            raise NeotoolsError('expected exactly one AlphaSmart already in direct USB SmallROM mode')
        raw = devices[0]
        device = Device(raw)
        device.init(flip_to_comms=False)
        usb.util.claim_interface(raw, 0)
        claimed = True
        write_buffer(device, args.address, args.buffer, args.timeout)
        print('SmallROM acknowledged programming; device remains in SmallROM mode.')
        return 0
    except (NeotoolsError, usb.core.USBError) as exc:
        print('Error: {}. No automatic retry; flash may be partially modified.'.format(exc), file=sys.stderr)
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
