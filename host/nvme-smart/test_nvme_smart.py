#!/usr/bin/env python3
# python3 host/nvme-smart/test_nvme_smart.py
# Runs nvme-smart.py against a fake /dev and fake nvme / smartctl binaries on PATH.
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, 'nvme-smart.py')

# nvme-cli 2.x output on the Micron 2500 of a Dell Pro Max with GB10 (shape, values made up).
NVME_JSON = {
    'critical_warning': 0, 'temperature': 314, 'avail_spare': 100, 'spare_thresh': 5,
    'percent_used': 1, 'data_units_read': 12345678, 'data_units_written': 8765432,
    'power_cycles': 61, 'power_on_hours': 412, 'unsafe_shutdowns': 9, 'media_errors': 0,
    'num_err_log_entries': 0, 'warning_temp_time': 0, 'critical_comp_time': 0,
}
SMARTCTL_JSON = {'nvme_smart_health_information_log': {
    'critical_warning': 0, 'temperature': 41, 'available_spare': 100, 'available_spare_threshold': 5,
    'percentage_used': 2, 'data_units_read': 10, 'data_units_written': 20, 'power_cycles': 3,
    'power_on_hours': 4, 'unsafe_shutdowns': 5, 'media_errors': 0, 'num_err_log_entries': 1,
}}


def fake_tool(bindir, name, payload, code=0):
    path = os.path.join(bindir, name)
    with open(path, 'w') as f:
        f.write(f"#!/bin/sh\n/bin/cat <<'X'\n{json.dumps(payload) if payload is not None else 'not json'}\nX\nexit {code}\n")
    os.chmod(path, os.stat(path).st_mode | stat.S_IEXEC)


class NvmeSmartTest(unittest.TestCase):
    def run_script(self, tools):
        root = tempfile.mkdtemp()
        dev, bindir = os.path.join(root, 'dev'), os.path.join(root, 'bin')
        os.makedirs(dev)
        os.makedirs(bindir)
        for n in ('nvme0', 'nvme0n1', 'nvme0n1p1', 'nvme-fabrics'):
            open(os.path.join(dev, n), 'w').close()
        for name, payload, code in tools:
            fake_tool(bindir, name, payload, code)
        out = os.path.join(root, 'state', 'nvme-smart.json')
        # PATH holds the fake tools only, so a real nvme / smartctl on this machine is never run.
        env = {'PATH': bindir, 'NVME_SMART_OUT': out, 'NVME_DEV_ROOT': dev}
        p = subprocess.run([sys.executable, '-I', SCRIPT], env=env, capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(oct(os.stat(out).st_mode & 0o777), '0o644')
        with open(out) as f:
            return json.load(f)

    def test_nvme_cli(self):
        data = self.run_script([('nvme', NVME_JSON, 0)])
        self.assertEqual([d['name'] for d in data['devices']], ['nvme0'])  # controllers only
        d = data['devices'][0]
        self.assertEqual(d['source'], 'nvme-cli')
        self.assertEqual(d['smart']['temperatureC'], 41)  # Kelvin converted
        self.assertEqual(d['smart']['percentUsed'], 1)
        self.assertEqual(d['smart']['unsafeShutdowns'], 9)
        self.assertEqual(data['tools'], ['nvme'])

    def test_smartctl_fallback(self):
        data = self.run_script([('nvme', None, 1), ('smartctl', SMARTCTL_JSON, 4)])
        d = data['devices'][0]
        self.assertEqual(d['source'], 'smartctl')
        self.assertEqual(d['smart']['temperatureC'], 41)
        self.assertEqual(d['smart']['spareThresholdPct'], 5)
        self.assertEqual(d['smart']['errorLogEntries'], 1)

    def test_no_tool(self):
        data = self.run_script([])
        self.assertEqual(data['tools'], [])
        self.assertEqual(data['devices'][0], {'name': 'nvme0', 'source': None, 'smart': None})

    def test_rejects_arguments(self):
        p = subprocess.run([sys.executable, '-I', SCRIPT, '/dev/sda'], capture_output=True)
        self.assertEqual(p.returncode, 2)


if __name__ == '__main__':
    unittest.main()
