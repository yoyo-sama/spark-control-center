#!/usr/bin/env python3
# python3 host/dgx-health/test_dgx_health.py
# Runs dgx-health.py with fake journalctl / dkms / systemctl / dpkg / nvidia-ctk on PATH
# and a fake root for /var/run and /usr/local/cuda.
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, 'dgx-health.py')

JOURNAL = """2026-12-01T10:00:00+0100 spark kernel: nvme nvme0: pci function 0004:01:00.0
2026-12-01T10:05:00+0100 spark kernel: NVRM: Xid (PCI:000f:01:00): 31, pid=1234, name=python3, Ch 00000008
2026-12-02T11:00:00+0100 spark kernel: NVRM: Xid (PCI:000f:01:00): 13, Graphics Exception
2026-12-03T12:00:00+0100 spark kernel: NVRM: Xid (PCI:000f:01:00): 31, pid=99, name=llama
"""
DKMS = """nvidia/580.95.05, 6.17.0-1008-nvidia, aarch64: installed
nvidia-fs/2.26, 6.17.0-1010-nvidia, aarch64: built
"""
FAILED = "fwupd-refresh.service loaded failed failed Refresh fwupd metadata\n"
DPKG_QUERY = "ii \tlinux-image-6.17.0-1008-nvidia\t6.17.0-1008.8\nii \tnvidia-driver-580-open\t580.95.05-0ubuntu1\nrc \tnvidia-driver-570-open\t570.1\nii \tbash\t5.2\nii \tdocker-ce\t5:28.5.1-1\n"
FWUPD_DEVICES = {"Devices": [
    {"Name": "System Firmware", "Vendor": "Dell Inc.", "Version": "5.36.0", "Plugin": "uefi_capsule",
     "DeviceId": "aaa", "Flags": ["internal", "updatable"]},
    {"Name": "Micron 2500", "Vendor": "Micron", "Version": "25000102", "Plugin": "nvme",
     "DeviceId": "bbb", "Flags": ["internal", "updatable"]},
    {"Name": "TPM", "Version": "1.0", "DeviceId": "ccc", "Flags": ["internal"]},
]}
FWUPD_UPDATES = {"Devices": [{"DeviceId": "aaa", "Releases": [
    {"Version": "5.40.0", "Summary": "Firmware for the Dell Pro Max GB10", "Urgency": "high"}]}]}


def fake_dispatch(bindir, name, cases):
    """A fake tool whose output depends on its first argument."""
    p = os.path.join(bindir, name)
    body = "#!/bin/sh\ncase \"$1\" in\n"
    for arg, out in cases.items():
        body += "  %s) /bin/cat <<'X'\n%s\nX\n  ;;\n" % (arg, out)
    body += "esac\n"
    with open(p, 'w') as f:
        f.write(body)
    os.chmod(p, os.stat(p).st_mode | stat.S_IEXEC)


def fake(bindir, name, stdout):
    p = os.path.join(bindir, name)
    with open(p, 'w') as f:
        f.write("#!/bin/sh\n/bin/cat <<'X'\n%sX\n" % stdout)
    os.chmod(p, os.stat(p).st_mode | stat.S_IEXEC)


class DgxHealthTest(unittest.TestCase):
    def run_script(self, tools, files=(), dispatch=None, previous=None, dirs=()):
        root = tempfile.mkdtemp()
        bindir = os.path.join(root, 'bin')
        os.makedirs(bindir)
        for name, out in tools.items():
            fake(bindir, name, out)
        for name, cases in (dispatch or {}).items():
            fake_dispatch(bindir, name, cases)
        fakeroot = os.path.join(root, 'root')
        for rel, content in files:
            os.makedirs(os.path.dirname(os.path.join(fakeroot, rel)), exist_ok=True)
            with open(os.path.join(fakeroot, rel), 'w') as f:
                f.write(content)
        for rel in dirs:
            os.makedirs(os.path.join(fakeroot, rel), exist_ok=True)
        out = os.path.join(root, 'state', 'health.json')
        if previous is not None:
            os.makedirs(os.path.dirname(out))
            with open(out, 'w') as f:
                json.dump(previous, f)
        env = {'PATH': bindir, 'DGX_HEALTH_OUT': out, 'DGX_HEALTH_ROOT': fakeroot}
        p = subprocess.run([sys.executable, '-I', SCRIPT], env=env, capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(oct(os.stat(out).st_mode & 0o777), '0o644')
        with open(out) as f:
            return json.load(f)

    def test_full(self):
        d = self.run_script(
            {'journalctl': JOURNAL, 'dkms': DKMS, 'systemctl': FAILED, 'dpkg': '',
             'nvidia-ctk': 'NVIDIA Container Toolkit CLI version 1.17.8\ncommit: abc\n'},
            [('var/run/reboot-required', '*** System restart required ***\n'),
             ('var/run/reboot-required.pkgs', 'linux-image-6.17.0-1010-nvidia\nlinux-base\nlinux-base\n'),
             ('usr/local/cuda/version.json', '{"cuda": {"name": "CUDA SDK", "version": "13.0.2"}}')])
        self.assertEqual(d['xid']['count'], 3)
        self.assertEqual(d['xid']['codes'], {'13': 1, '31': 2})
        self.assertEqual(d['xid']['recent'][0]['time'], '2026-12-01T10:05:00+0100')
        self.assertEqual(d['xid']['recent'][0]['detail'], 'pid=1234, name=python3, Ch 00000008')
        self.assertEqual(d['dkms'][0], {'module': 'nvidia', 'version': '580.95.05',
                                        'kernel': '6.17.0-1008-nvidia', 'status': 'installed'})
        self.assertEqual(d['dkms'][1]['status'], 'built')
        self.assertEqual(d['reboot'], {'required': True, 'packages': ['linux-base', 'linux-image-6.17.0-1010-nvidia']})
        self.assertEqual(d['failedUnits'], ['fwupd-refresh.service'])
        self.assertEqual(d['dpkgAudit'], [])
        self.assertEqual(d['containerToolkit'], '1.17.8')
        self.assertEqual(d['cudaToolkit'], '13.0.2')

    def test_firmware_and_packages(self):
        d = self.run_script(
            {'dpkg-query': DPKG_QUERY},
            dispatch={'fwupdmgr': {'get-devices': json.dumps(FWUPD_DEVICES), 'get-updates': json.dumps(FWUPD_UPDATES)}})
        self.assertEqual([p['name'] for p in d['packages']],
                         ['docker-ce', 'linux-image-6.17.0-1008-nvidia', 'nvidia-driver-580-open'])
        self.assertEqual(len(d['firmware']), 2)  # the TPM is not updatable
        bios = d['firmware'][0]
        self.assertEqual(bios['version'], '5.36.0')
        self.assertEqual(bios['update'], {'version': '5.40.0', 'summary': 'Firmware for the Dell Pro Max GB10', 'urgency': 'high'})
        self.assertIsNone(d['firmware'][1]['update'])

    def test_fwupd_without_updates(self):
        # get-updates prints a sentence and exits 2 when nothing is pending
        d = self.run_script({}, dispatch={'fwupdmgr': {'get-devices': json.dumps(FWUPD_DEVICES),
                                                        'get-updates': 'No updatable devices'}})
        self.assertEqual([f['update'] for f in d['firmware']], [None, None])

    def test_disk_usage_without_double_counting(self):
        du = {'*/var/lib/docker': '5000', '*/.cache/huggingface': '3000', '*/.ollama': '1000', '*/home/spark': '4500'}
        dirs = ['var/lib/docker', 'home/spark/.cache/huggingface', 'home/spark/.ollama', 'home/empty']
        # du is called as: du -sx -B1 <path> -> dispatch on the 3rd argument
        root = tempfile.mkdtemp()
        bindir = os.path.join(root, 'bin')
        os.makedirs(bindir)
        body = '#!/bin/sh\ncase "$3" in\n' + ''.join('  %s) echo "%s\t$3";;\n' % (k, v) for k, v in du.items()) + 'esac\n'
        with open(os.path.join(bindir, 'du'), 'w') as f:
            f.write(body)
        os.chmod(os.path.join(bindir, 'du'), 0o755)
        fakeroot = os.path.join(root, 'root')
        for rel in dirs:
            os.makedirs(os.path.join(fakeroot, rel))
        out = os.path.join(root, 'state', 'health.json')
        env = {'PATH': bindir, 'DGX_HEALTH_OUT': out, 'DGX_HEALTH_ROOT': fakeroot}
        subprocess.run([sys.executable, '-I', SCRIPT], env=env, check=True)
        with open(out) as f:
            usage = json.load(f)['diskUsage']
        by = {i['label']: (i['category'], i['bytes']) for i in usage['items']}
        self.assertEqual(by['Docker (images, containers, volumes)'], ('docker', 5000))
        self.assertEqual(by['~spark/.cache/huggingface'], ('models', 3000))
        self.assertEqual(by['~spark/.ollama'], ('models', 1000))
        self.assertEqual(by['/home/spark (without models)'], ('home', 500))
        self.assertNotIn('/home/empty (without models)', by)  # du gave nothing
        self.assertEqual(by['System and everything else'][0], 'system')
        # second run within the hour: carried over, du not called again (it would now fail)
        os.unlink(os.path.join(bindir, 'du'))
        subprocess.run([sys.executable, '-I', SCRIPT], env=env, check=True)
        with open(out) as f:
            again = json.load(f)['diskUsage']
        self.assertEqual(again['measuredEpoch'], usage['measuredEpoch'])
        # an hour later it is measured again (and du is gone: only the system line remains)
        with open(out) as f:
            snap = json.load(f)
        snap['diskUsage']['measuredEpoch'] -= 3601
        with open(out, 'w') as f:
            json.dump(snap, f)
        subprocess.run([sys.executable, '-I', SCRIPT], env=env, check=True)
        with open(out) as f:
            third = json.load(f)['diskUsage']
        self.assertEqual([i['category'] for i in third['items']], ['system'])

    def test_nothing_available(self):
        d = self.run_script({})
        self.assertIsNone(d['xid'])
        self.assertIsNone(d['dkms'])
        self.assertIsNone(d['failedUnits'])
        self.assertEqual(d['reboot'], {'required': False, 'packages': []})
        self.assertIsNone(d['containerToolkit'])
        self.assertIsNone(d['cudaToolkit'])
        self.assertIsNone(d['firmware'])
        self.assertIsNone(d['packages'])

    def test_rejects_arguments(self):
        p = subprocess.run([sys.executable, '-I', SCRIPT, 'x'], capture_output=True)
        self.assertEqual(p.returncode, 2)


if __name__ == '__main__':
    unittest.main()
