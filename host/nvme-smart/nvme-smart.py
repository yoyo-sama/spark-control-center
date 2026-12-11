#!/usr/bin/env python3
# Snapshots the NVMe SMART / health log of every controller into a JSON file the
# (unprivileged) app container can read: the log needs root (admin ioctl on /dev/nvmeN).
# Read-only: `nvme smart-log` and `smartctl -a` only read the drive's log page.
# One-way flow: host -> nvme-smart.json -> app. The app never triggers this script.
#
# Idea taken from MyDGX (github.com/yadox666/MyDGX, MIT, scripts/nvme-smart-reader.sh),
# reimplemented here: Python instead of bash so each payload is validated as JSON and
# the field names of nvme-cli and smartctl are normalized before the app reads them.
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

OUT = os.environ.get('NVME_SMART_OUT', '/var/lib/spark-control-center/nvme-smart.json')
DEV_ROOT = os.environ.get('NVME_DEV_ROOT', '/dev')
CONTROLLER_RE = re.compile(r'^nvme\d+$')

# Normalized key -> accepted names (nvme-cli 1.x / 2.x, then smartctl).
FIELDS = {
    'criticalWarning': ('critical_warning',),
    'availableSparePct': ('avail_spare', 'available_spare'),
    'spareThresholdPct': ('spare_thresh', 'available_spare_threshold'),
    'percentUsed': ('percent_used', 'percentage_used'),
    'dataUnitsRead': ('data_units_read',),
    'dataUnitsWritten': ('data_units_written',),
    'powerCycles': ('power_cycles',),
    'powerOnHours': ('power_on_hours',),
    'unsafeShutdowns': ('unsafe_shutdowns',),
    'mediaErrors': ('media_errors',),
    'errorLogEntries': ('num_err_log_entries',),
    'warningTempMinutes': ('warning_temp_time',),
    'criticalTempMinutes': ('critical_comp_time',),
}


def to_int(value):
    # nvme-cli prints some counters as strings ("1,234" in a few versions); bool is not a count.
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        s = value.replace(',', '').strip()
        if re.fullmatch(r'\d+', s):
            return int(s)
    return None


def normalize(log):
    out = {}
    for key, names in FIELDS.items():
        out[key] = None
        for name in names:
            if name in log:
                out[key] = to_int(log[name])
                break
    temp = to_int(log.get('temperature'))
    # The NVMe log reports Kelvin; nvme-cli passes it through, smartctl converts to °C.
    out['temperatureC'] = None if temp is None else (temp - 273 if temp > 200 else temp)
    return out


def run(argv, ok_codes=(0,)):
    try:
        p = subprocess.run(argv, capture_output=True, text=True, timeout=15, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if p.returncode not in ok_codes:
        return None
    try:
        data = json.loads(p.stdout)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def read_controller(dev):
    nvme = shutil.which('nvme')
    if nvme:
        log = run([nvme, 'smart-log', '-o', 'json', dev])
        if log:
            return 'nvme-cli', normalize(log)
    smartctl = shutil.which('smartctl')
    if smartctl:
        # smartctl's exit code is a bit mask: bits 2+ only report what it found on the drive.
        data = run([smartctl, '--json=c', '-a', dev], ok_codes=tuple(range(4, 256, 4)) + (0,))
        log = (data or {}).get('nvme_smart_health_information_log')
        if isinstance(log, dict):
            return 'smartctl', normalize(log)
    return None, None


def main():
    if len(sys.argv) > 1:
        print('nvme-smart.py takes no arguments', file=sys.stderr)
        return 2
    devices = []
    try:
        names = sorted(n for n in os.listdir(DEV_ROOT) if CONTROLLER_RE.match(n))
    except OSError:
        names = []
    for name in names:
        source, smart = read_controller(os.path.join(DEV_ROOT, name))
        devices.append({'name': name, 'source': source, 'smart': smart})
    tools = [t for t in ('nvme', 'smartctl') if shutil.which(t)]
    payload = {
        'generatedAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'tools': tools,
        'devices': devices,
    }
    out_dir = os.path.dirname(OUT)
    os.makedirs(out_dir, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=out_dir, prefix='.nvme-smart.')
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
