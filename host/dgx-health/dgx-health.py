#!/usr/bin/env python3
# Snapshots the platform health facts the (unprivileged) app container cannot read
# itself into /var/lib/spark-control-center/health.json:
# - NVIDIA Xid errors in the kernel log of the last 7 days (journalctl needs root/adm);
# - DKMS module states, reboot-required flag and packages, failed systemd units;
# - half-installed packages (dpkg --audit), NVIDIA Container Toolkit and CUDA toolkit versions.
# Read-only: every command only reads. Fixed argv, no shell, no argument accepted.
# One-way flow: host -> health.json -> app. The app never triggers this script.
#
# Idea taken from MyDGX (github.com/yadox666/MyDGX, MIT: System > Platform / Health Center),
# reimplemented.
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

OUT = os.environ.get('DGX_HEALTH_OUT', '/var/lib/spark-control-center/health.json')
ROOT = os.environ.get('DGX_HEALTH_ROOT', '/')  # tests point it at a fake tree
XID_RE = re.compile(r'NVRM: Xid \(([^)]*)\): (\d+)(?:, (.*))?')
XID_KEEP = 20


def path(*parts):
    return os.path.join(ROOT, *parts)


def run(argv, timeout=30):
    """stdout, or None when the tool is missing, fails to start or times out."""
    if not shutil.which(argv[0]):
        return None
    try:
        p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return p.stdout


def read(p):
    try:
        with open(p) as f:
            return f.read()
    except OSError:
        return None


def xid_errors():
    out = run(['journalctl', '-k', '--since', '-7d', '--no-pager', '-o', 'short-iso'], timeout=60)
    if out is None:
        return None
    events = []
    for line in out.splitlines():
        m = XID_RE.search(line)
        if not m:
            continue
        stamp = line.split(' ', 1)[0]
        events.append({'time': stamp, 'device': m.group(1), 'code': int(m.group(2)),
                       'detail': (m.group(3) or '')[:200]})
    codes = {}
    for e in events:
        codes[e['code']] = codes.get(e['code'], 0) + 1
    return {'count': len(events), 'codes': {str(k): v for k, v in sorted(codes.items())},
            'recent': events[-XID_KEEP:]}


def dkms():
    # "nvidia/580.95.05, 6.17.0-1008-nvidia, aarch64: installed" (dkms 3; dkms 2 uses ", " for the version)
    out = run(['dkms', 'status'])
    if out is None:
        return None
    modules = []
    for line in out.splitlines():
        line = line.strip()
        if not line or ':' not in line:
            continue
        head, status = line.rsplit(':', 1)
        parts = [p.strip() for p in head.replace('/', ', ', 1).split(',')]
        modules.append({'module': parts[0], 'version': parts[1] if len(parts) > 1 else None,
                        'kernel': parts[2] if len(parts) > 2 else None, 'status': status.strip()[:120]})
    return modules


def reboot_required():
    flag = os.path.exists(path('var/run/reboot-required'))
    pkgs = read(path('var/run/reboot-required.pkgs')) or ''
    return {'required': flag, 'packages': sorted({p.strip() for p in pkgs.splitlines() if p.strip()})}


def failed_units():
    out = run(['systemctl', 'list-units', '--state=failed', '--no-legend', '--plain'])
    if out is None:
        return None
    return [line.split()[0] for line in out.splitlines() if line.strip()]


def dpkg_audit():
    out = run(['dpkg', '--audit'])
    if out is None:
        return None
    return [line for line in out.splitlines() if line.strip()][:20]


def toolkit_version():
    out = run(['nvidia-ctk', '--version'])
    m = re.search(r'version\s+(\S+)', out or '')
    return m.group(1) if m else None


def cuda_toolkit_version():
    raw = read(path('usr/local/cuda/version.json'))
    try:
        return json.loads(raw)['cuda']['version'] if raw else None
    except (ValueError, KeyError, TypeError):
        return None


def main():
    if len(sys.argv) > 1:
        print('dgx-health.py takes no arguments', file=sys.stderr)
        return 2
    payload = {
        'generatedAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'xid': xid_errors(),
        'dkms': dkms(),
        'reboot': reboot_required(),
        'failedUnits': failed_units(),
        'dpkgAudit': dpkg_audit(),
        'containerToolkit': toolkit_version(),
        'cudaToolkit': cuda_toolkit_version(),
    }
    out_dir = os.path.dirname(OUT)
    os.makedirs(out_dir, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=out_dir, prefix='.health.')
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(payload, f)
        os.chmod(tmp, 0o644)
        os.replace(tmp, OUT)
    except BaseException:
        os.unlink(tmp)
        raise
    return 0


if __name__ == '__main__':
    sys.exit(main())
