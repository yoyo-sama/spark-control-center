#!/usr/bin/env python3
# Snapshots the platform health facts the (unprivileged) app container cannot read
# itself into /var/lib/spark-control-center/health.json:
# - NVIDIA Xid errors in the kernel log of the last 7 days (journalctl needs root/adm);
# - DKMS module states, reboot-required flag and packages, failed systemd units;
# - half-installed packages (dpkg --audit), NVIDIA Container Toolkit and CUDA toolkit versions;
# - firmware known to fwupd and pending firmware updates (from fwupd's cached metadata,
#   never refreshed here), and the installed versions of the key platform packages;
# - where the root filesystem space goes (Docker, AI models, each home, rest of the system),
#   measured with du at most once an hour (DISK_USAGE_EVERY_S) and carried over in between.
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


# Installed versions worth showing: kernel, NVIDIA driver/CUDA stack, containers, DGX packages.
KEY_PACKAGES = re.compile(
    r'^(linux-image-\S*nvidia\S*|nvidia-driver-\S+|nvidia-(kernel|utils)-\S+|libnvidia-compute-\S+|'
    r'cuda-toolkit-\S+|cuda-drivers\S*|nvidia-container-toolkit|docker-ce|docker-ce-cli|containerd\.io|'
    r'dgx-\S+|nvidia-dgx-\S+|nvidia-spark-\S+|fwupd|mlnx-\S+|doca-\S+)$')
PACKAGES_KEEP = 60


def packages():
    out = run(['dpkg-query', '-W', '-f', '${db:Status-Abbrev}\t${Package}\t${Version}\n'])
    if out is None:
        return None
    found = []
    for line in out.splitlines():
        parts = line.split('\t')
        if len(parts) != 3 or not parts[0].startswith('ii'):
            continue
        if KEY_PACKAGES.match(parts[1]):
            found.append({'name': parts[1], 'version': parts[2]})
    return sorted(found, key=lambda p: p['name'])[:PACKAGES_KEEP]


def _json(out):
    try:
        data = json.loads(out) if out else None
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _str(v, n=200):
    return v[:n] if isinstance(v, str) else None


def firmware():
    # get-devices lists every device fwupd knows; get-updates the ones with a newer release
    # in the metadata already downloaded by fwupd-refresh.timer (no network access here).
    devices = _json(run(['fwupdmgr', 'get-devices', '--json'], timeout=60))
    if devices is None:
        return None
    updates = _json(run(['fwupdmgr', 'get-updates', '--json', '--no-unreported-check',
                         '--no-metadata-check'], timeout=60)) or {}
    pending = {}
    for d in updates.get('Devices') or []:
        rel = (d.get('Releases') or [None])[0]
        if isinstance(d, dict) and isinstance(rel, dict) and d.get('DeviceId'):
            pending[d['DeviceId']] = {'version': _str(rel.get('Version'), 64), 'summary': _str(rel.get('Summary')),
                                      'urgency': _str(rel.get('Urgency'), 16)}
    out = []
    for d in devices.get('Devices') or []:
        if not isinstance(d, dict) or 'updatable' not in (d.get('Flags') or []):
            continue
        out.append({'name': _str(d.get('Name'), 120), 'vendor': _str(d.get('Vendor'), 80),
                    'version': _str(d.get('Version'), 64), 'plugin': _str(d.get('Plugin'), 40),
                    'update': pending.get(d.get('DeviceId'))})
    return out


DISK_USAGE_EVERY_S = int(os.environ.get('DGX_DISK_USAGE_EVERY_S', '3600'))
# Model stores inside a home (relative) or system-wide (absolute). Counted as "models" and
# subtracted from their home so that no byte is counted twice.
MODEL_DIRS_IN_HOME = ['.cache/huggingface', '.ollama', 'comfyui-spark/models', '.cache/torch', '.lmstudio/models']
MODEL_DIRS_SYSTEM = ['usr/share/ollama/.ollama', 'var/lib/ollama']


def du(p):
    # -x: stay on the root filesystem (a mounted data disk is not "root space").
    out = run(['du', '-sx', '-B1', p], timeout=900)
    try:
        return int(out.split()[0]) if out else None
    except (ValueError, IndexError):
        return None


def disk_usage(previous, now):
    prev = (previous or {}).get('diskUsage')
    if isinstance(prev, dict) and isinstance(prev.get('measuredEpoch'), (int, float)) \
            and now - prev['measuredEpoch'] < DISK_USAGE_EVERY_S:
        return prev
    try:
        st = os.statvfs(ROOT)
    except OSError:
        return None
    total = st.f_blocks * st.f_frsize
    used = (st.f_blocks - st.f_bfree) * st.f_frsize
    items = []

    def add(category, label, p, size):
        if size:
            items.append({'category': category, 'label': label, 'path': '/' + os.path.relpath(p, ROOT), 'bytes': size})

    docker = path('var/lib/docker')
    if os.path.isdir(docker):
        add('docker', 'Docker (images, containers, volumes)', docker, du(docker))
    for rel in MODEL_DIRS_SYSTEM:
        d = path(rel)
        if os.path.isdir(d):
            add('models', '/' + rel, d, du(d))
    homes = path('home')
    try:
        users = sorted(n for n in os.listdir(homes) if os.path.isdir(os.path.join(homes, n)))
    except OSError:
        users = []
    for user in users:
        h = os.path.join(homes, user)
        total_home = du(h)
        models = 0
        for rel in MODEL_DIRS_IN_HOME:
            d = os.path.join(h, rel)
            if os.path.isdir(d) and not os.path.islink(d):
                size = du(d)
                if size:
                    models += size
                    add('models', '~%s/%s' % (user, rel), d, size)
        if total_home is not None:
            add('home', '/home/%s (without models)' % user, h, max(0, total_home - models))
    counted = sum(i['bytes'] for i in items)
    items.append({'category': 'system', 'label': 'System and everything else', 'path': '/',
                  'bytes': max(0, used - counted)})
    return {'measuredAt': datetime.fromtimestamp(now, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
            'measuredEpoch': now, 'fsTotalBytes': total, 'fsUsedBytes': used, 'items': items}


def main():
    if len(sys.argv) > 1:
        print('dgx-health.py takes no arguments', file=sys.stderr)
        return 2
    try:
        with open(OUT) as f:
            previous = json.load(f)
    except (OSError, ValueError):
        previous = None
    now = datetime.now(timezone.utc).timestamp()
    payload = {
        'generatedAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'xid': xid_errors(),
        'dkms': dkms(),
        'reboot': reboot_required(),
        'failedUnits': failed_units(),
        'dpkgAudit': dpkg_audit(),
        'containerToolkit': toolkit_version(),
        'cudaToolkit': cuda_toolkit_version(),
        'firmware': firmware(),
        'packages': packages(),
        'diskUsage': disk_usage(previous, now),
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
