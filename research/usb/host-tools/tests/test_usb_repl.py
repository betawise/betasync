import unittest
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))

from usb_repl import exchange, parse_command, repl
from neotools.util import NeotoolsError


class Transport:
    def __init__(self, responses):
        self.responses = iter(responses)
        self.writes = []

    def write(self, data, timeout=None):
        self.writes.append(bytes(data))

    def read(self, length, timeout=None):
        return next(self.responses)


class USBReplTests(unittest.TestCase):
    def test_headers_and_payload(self):
        self.assertEqual(parse_command('17 0x410000 --arg 0001'),
                         (bytes.fromhex('1700410000000159'), b''))
        self.assertEqual(parse_command('02 4 "4e 71 4e 75"'),
                         (bytes.fromhex('0200000004018289'), bytes.fromhex('4e714e75')))
        self.assertEqual(parse_command('02 2 abcd --arg ffff')[0],
                         bytes.fromhex('0200000002ffff02'))
        self.assertEqual(parse_command('16 0')[0], bytes.fromhex('1600000000000016'))

    def test_invalid_input(self):
        for line in ('17', '100 0', '17 100000000', '17 -1', '17 0 --arg 10000',
                     '17 0 --arg', '02 4 aabb', '02 0', '02 1 z0',
                     '02 801 ' + 'aa' * 2049):
            with self.subTest(line=line[:60]), self.assertRaises(ValueError):
                parse_command(line)

    def test_stage_acknowledgments(self):
        device = Transport([bytes.fromhex('4200000000000042'),
                            bytes.fromhex('4300000000000043')])
        output = []
        exchange(device, *parse_command('02 4 4e714e75'), output=output.append)
        self.assertEqual(device.writes, [bytes.fromhex('0200000004018289'),
                                         bytes.fromhex('4e714e75')])
        self.assertTrue(any('code=43' in s for s in output))
        self.assertIn('  READY: block upload accepted; ready for payload', output)
        self.assertIn('  ACK: block received and data checksum accepted; staged, not programmed', output)

    def test_statuses_errors_and_unexpected_responses(self):
        for command, response, expected in [
            ('0b 0', '4700000000000047', 'program-staged-block operation acknowledged'),
            ('17 410000 --arg 0', '5500000000000055', 'zero length skips erase'),
            ('0b 0', '8c0000000000008c', 'ERROR: SmallROM erase/program/segment operation failed'),
            ('18 0', '9900000000000099', 'UNKNOWN: unrecognized response'),
            ('17 410000 --arg 0', '4700000000000047', 'Unexpected response: expected 55'),
            ('18 0', '90ffffffff00008c', 'error number (signed 32-bit): -1'),
        ]:
            with self.subTest(command=command, response=response):
                output = []
                exchange(Transport([bytes.fromhex(response)]), *parse_command(command), output=output.append)
                self.assertTrue(any(expected in line for line in output), output)

    def test_rejected_upload_does_not_send_payload(self):
        for response in ('8f0000000000008f', '5600000000000056'):
            device = Transport([bytes.fromhex(response)])
            exchange(device, *parse_command('02 2 abcd'), output=lambda s: None)
            self.assertEqual(len(device.writes), 1)

    def test_payload_response_and_corrupt_header(self):
        device = Transport([bytes.fromhex('4000000002000345'), b'\x01\x02'])
        output = []
        exchange(device, *parse_command('00 0'), output=output.append)
        self.assertIn('RX data (2): 01 02', output)
        for response in (b'', bytes.fromhex('4200000000000043')):
            device = Transport([response])
            with self.assertRaises(NeotoolsError):
                exchange(device, *parse_command('02 2 abcd'), output=lambda s: None)
            self.assertEqual(len(device.writes), 1)

    def test_repl_keeps_state_and_recovers_from_input_error(self):
        lines = iter(['help', 'nonsense', '16 0', '18 0', 'quit'])
        device = Transport([bytes.fromhex('5400000000000054'),
                            bytes.fromhex('5600000000000056')])
        repl(device, input_fn=lambda prompt: next(lines), output=lambda s: None)
        self.assertEqual(device.writes, [bytes.fromhex('1600000000000016'),
                                         bytes.fromhex('1800000000000018')])


if __name__ == '__main__':
    unittest.main()
