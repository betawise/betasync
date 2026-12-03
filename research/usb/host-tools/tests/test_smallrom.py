import unittest
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))

from smallrom import plan_write, write_buffer
from neotools.util import NeotoolsError


def reply(code):
    return bytes([code, 0, 0, 0, 0, 0, 0, code])


class Transport:
    def __init__(self, replies):
        self.replies = iter(replies)
        self.writes = []

    def write(self, data, timeout=None):
        self.writes.append(bytes(data))

    def read(self, length, timeout=None):
        return next(self.replies)


class SmallROMTests(unittest.TestCase):
    responses = [b'Switched'] + [reply(c) for c in (0x92, 0x56, 0x54, 0x55, 0x42, 0x43, 0x47)]

    def test_addressed_write_sequence(self):
        device = Transport(self.responses)
        write_buffer(device, 0x410002, bytes.fromhex('4e71'))
        # Independently specified on-wire headers, including their checksums.
        self.assertEqual(device.writes, [
            b'?\xff\x00reset', b'?Swtch\x00\x00',
            bytes.fromhex('1a0000000000001a'),
            bytes.fromhex('1800000000000018'),
            bytes.fromhex('1600000000000016'),
            bytes.fromhex('1700410000000159'),
            bytes.fromhex('020000000402bdc5'),
            bytes.fromhex('ffff4e71'),
            bytes.fromhex('0b0000000000000b'),
        ])

    def test_every_failed_ack_stops_before_next_write(self):
        for index in range(len(self.responses)):
            for bad in (b'', bytes(8), b'bad-csum'):
                with self.subTest(index=index, bad=bad):
                    device = Transport(self.responses[:index] + [bad])
                    with self.assertRaises(NeotoolsError):
                        write_buffer(device, 0x410000, b'\x4e\x71')
                    self.assertEqual(len(device.writes), index + 2)

    def test_normal_firmware_rejected_before_erase(self):
        device = Transport([b'Switched', reply(0x58)])
        with self.assertRaises(NeotoolsError):
            write_buffer(device, 0x410000, b'\x4e\x71')
        self.assertEqual(len(device.writes), 3)

    def test_bounds(self):
        for address, data in [(0x410001, b'xx'), (0x3ffffe, b'xx'),
                              (0x600000, b'xx'), (0x410000, b''),
                              (0x410000, b'x'), (0x410000, b'x' * 1026),
                              (0x4103fe, b'xxxx')]:
            with self.subTest(address=address, length=len(data)):
                device = Transport([])
                with self.assertRaises(ValueError):
                    write_buffer(device, address, data)
                self.assertEqual(device.writes, [])
        self.assertEqual(plan_write(0x410000, b'x' * 1024), (0x410000, b'x' * 1024))
        self.assertEqual(plan_write(0x4103fe, b'xx'), (0x410000, b'\xff' * 1022 + b'xx'))


if __name__ == '__main__':
    unittest.main()
