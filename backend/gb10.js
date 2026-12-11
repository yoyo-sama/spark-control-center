// GB10 tuning API: exposes desired/actual/status for GPU clock, persistence,
// swap and vm.swappiness knobs. Never applies anything itself — that's
// host/gb10-tuning/apply.py's job, run out-of-band. This module only reads
// /proc + nvidia-smi and reads/writes state.json (desired) + result.json
// (last apply outcome, written by apply.py).
const express = require('express');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const Docker = require('dockerode');
const { memo } = require('./metrics');
const cpufreq = require('./cpufreq');
const thermal = require('./thermal');
const storage = require('./storage');
const memory = require('./memory');
const reboot = require('./reboot');

const execFileAsync = promisify(execFile);

const router = express.Router();
const docker = new Docker({ socketPath: '/var/run/docker.sock' });

const STATE_DIR = process.env.GB10_STATE_DIR || '/etc/gb10-tuning';
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const RESULT_FILE = path.join(STATE_DIR, 'result.json');
const THERMAL_SCRIPT = process.env.GB10_THERMAL_SCRIPT || 'thermal-monitor.sh';

const DEFAULT_DESIRED = {
  version: 1,
  updatedAt: null,
  gpuClockLimitMhz: 2100,
  gpuPersistenceMode: true,
  swapDisabled: false,
  vmSwappiness: 10,
  thermalMonitor: false,
  cpuBigCoreMaxMhz: 3000,
};

const BOUNDS = {
  gpuClockLimitMhz: (v) => v === null || (Number.isInteger(v) && v >= 300 && v <= 3003),
  gpuPersistenceMode: (v) => typeof v === 'boolean',
  swapDisabled: (v) => typeof v === 'boolean',
  vmSwappiness: (v) => Number.isInteger(v) && v >= 0 && v <= 100,
  thermalMonitor: (v) => typeof v === 'boolean',
  // Never below the A725 max (2808 MHz): the X925 would become the slower cores.
  cpuBigCoreMaxMhz: (v) => v === null || (Number.isInteger(v) && v >= cpufreq.CPU_FLOOR_MHZ && v <= 5000),
};

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

// Stored = exactly what the user has set (persisted verbatim to state.json).
// Desired = stored merged onto defaults, only for display/API-contract purposes —
// never written to disk, so apply.py's `if "<key>" in state` never sees a key
// the user didn't actually configure.
function readStored() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function readLastApply() {
  try {
    return JSON.parse(fs.readFileSync(RESULT_FILE, 'utf8'));
  } catch {
    return null;
  }
}

async function readGpuActual() {
  try {
    const { stdout } = await execFileAsync('nvidia-smi', [
      '-i', '0',
      '--query-gpu=persistence_mode,clocks.gr,clocks.applications.graphics,clocks.max.graphics,temperature.gpu,power.draw',
      '--format=csv,noheader,nounits',
    ]);
    const [persistence, clockCur, clockApp, clockMax, temp, power] = stdout.trim().split(',').map((s) => s.trim());
    return {
      gpuPersistenceMode: persistence === 'Enabled' ? true : persistence === 'Disabled' ? false : null,
      gpuClockCurrentMhz: num(clockCur),
      gpuClockApplicationsMhz: num(clockApp),
      gpuClockMaxMhz: num(clockMax),
      gpuTemperatureCelsius: num(temp),
      gpuPowerDrawWatts: num(power),
    };
  } catch {
    return {
      gpuPersistenceMode: null,
      gpuClockCurrentMhz: null,
      gpuClockApplicationsMhz: null,
      gpuClockMaxMhz: null,
      gpuTemperatureCelsius: null,
      gpuPowerDrawWatts: null,
    };
  }
}

function readSwapActual() {
  try {
    const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
    const total = parseInt(meminfo.match(/SwapTotal:\s+(\d+) kB/)[1], 10) * 1024;
    const free = parseInt(meminfo.match(/SwapFree:\s+(\d+) kB/)[1], 10) * 1024;
    return { swapTotalBytes: total, swapUsedBytes: total - free };
  } catch {
    return { swapTotalBytes: null, swapUsedBytes: null };
  }
}

function readVmSwappiness() {
  try {
    return parseInt(fs.readFileSync('/proc/sys/vm/swappiness', 'utf8').trim(), 10);
  } catch {
    return null;
  }
}

function readThermalMonitor() {
  try {
    const pids = fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p));
    for (const pid of pids) {
      try {
        if (fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(THERMAL_SCRIPT)) return true;
      } catch {
        // pid can vanish mid-scan, that's normal
      }
    }
    return false;
  } catch {
    return null;
  }
}

async function _readActual() {
  const gpu = await readGpuActual();
  const swap = readSwapActual();
  const bigCores = cpufreq.readBigCores();
  return {
    gpuPersistenceMode: gpu.gpuPersistenceMode,
    gpuClockCurrentMhz: gpu.gpuClockCurrentMhz,
    gpuClockApplicationsMhz: gpu.gpuClockApplicationsMhz,
    gpuClockMaxMhz: gpu.gpuClockMaxMhz,
    gpuTemperatureCelsius: gpu.gpuTemperatureCelsius,
    gpuPowerDrawWatts: gpu.gpuPowerDrawWatts,
    swapTotalBytes: swap.swapTotalBytes,
    swapUsedBytes: swap.swapUsedBytes,
    vmSwappiness: readVmSwappiness(),
    thermalMonitor: readThermalMonitor(),
    ...cpufreq.summarize(bigCores),
    _cpuBigCores: bigCores,
  };
}
// Also collapses readThermalMonitor()'s scan of every /proc/<pid>/cmdline on the host,
// which would otherwise run on every call.
const readActual = memo(_readActual, 2000);

const KEYS = ['gpuClockLimitMhz', 'gpuPersistenceMode', 'swapDisabled', 'vmSwappiness', 'thermalMonitor', 'cpuBigCoreMaxMhz'];

function computeKeyStatus(key, desired, actual, lastApply) {
  // apply.py writes actions as a list of {key, status, detail}.
  const action = Array.isArray(lastApply.actions) ? lastApply.actions.find((a) => a.key === key) : null;
  if (action && (action.status === 'failed' || action.status === 'skipped')) {
    return { state: action.status, message: action.detail || '' };
  }
  const n = desired[key];
  if (key === 'gpuPersistenceMode' || key === 'thermalMonitor' || key === 'vmSwappiness') {
    return actual[key] === n
      ? { state: 'ok', message: '' }
      : { state: 'diverged', message: `Host reports ${actual[key]}, desired ${n}` };
  }
  if (key === 'swapDisabled') {
    const isDisabled = actual.swapTotalBytes === 0;
    return (n === true) === isDisabled
      ? { state: 'ok', message: '' }
      : { state: 'diverged', message: `Host reports ${actual.swapTotalBytes} bytes swap, desired disabled=${n}` };
  }
  if (key === 'cpuBigCoreMaxMhz') return cpufreq.capStatus(n, actual._cpuBigCores);
  // gpuClockLimitMhz
  if (n === null) return { state: 'ok', message: '' };
  if (actual.gpuClockCurrentMhz === null) return { state: 'unverified', message: 'GPU idle, cap not observable' };
  if (actual.gpuClockCurrentMhz > n + 15) {
    return { state: 'diverged', message: 'GPU running above the requested cap — this firmware likely ignores -lgc' };
  }
  if (actual.gpuClockCurrentMhz < n - 50) {
    return { state: 'unverified', message: 'GPU idle, cap not observable' };
  }
  return { state: 'ok', message: '' };
}

function computeStatus(stored, desired, actual, lastApply) {
  const status = {};
  for (const key of KEYS) {
    if (!(key in stored)) {
      status[key] = { state: 'unset', message: 'Not configured — this setting is not managed yet' };
    } else if (!lastApply) {
      status[key] = { state: 'pending', message: 'Pipeline not installed' };
    } else if (lastApply.stateUpdatedAt !== desired.updatedAt) {
      status[key] = { state: 'pending', message: 'Change not applied yet' };
    } else {
      status[key] = computeKeyStatus(key, desired, actual, lastApply);
    }
  }
  return status;
}

async function buildFullState(stored) {
  const desired = { ...DEFAULT_DESIRED, ...stored };
  const { _cpuBigCores, ...actual } = await readActual();
  const lastApply = readLastApply();
  return {
    desired,
    actual,
    status: computeStatus(stored, desired, { ...actual, _cpuBigCores }, lastApply),
    lastApply,
    pipelineInstalled: lastApply !== null,
  };
}

router.get('/state', async (req, res) => {
  res.json(await buildFullState(readStored()));
});

// Read-only: fans, thermal zones and firmware versions. Not part of the desired/actual
// pipeline, since nothing here is applied to the host.
const readThermal = memo(async () => thermal.readThermal(), 2000);
router.get('/thermal', async (req, res) => {
  res.json(await readThermal());
});

// Read-only: disks (model, technology, interface, capacity) and free space per partition.
const readStorage = memo(async () => storage.readStorage(), 5000);
router.get('/storage', async (req, res) => {
  res.json(await readStorage());
});

// Unified memory: one bar for CUDA processes / other use / reclaimable cache / free,
// plus the biggest processes. Container names resolve the CUDA processes' cgroups.
async function readGpuApps() {
  try {
    const { stdout } = await execFileAsync('nvidia-smi', [
      '--query-compute-apps=pid,process_name,used_memory',
      '--format=csv,noheader,nounits',
    ]);
    return memory.parseComputeApps(stdout);
  } catch {
    return [];
  }
}

async function readContainerNames() {
  try {
    const list = await docker.listContainers({ all: true });
    return new Map(list.map((c) => [c.Id, (c.Names[0] || '').replace(/^\//, '') || c.Id.slice(0, 12)]));
  } catch {
    return new Map();
  }
}

const readMemory = memo(async () => {
  const [gpuApps, containerNames] = await Promise.all([readGpuApps(), readContainerNames()]);
  return memory.readMemory({ procRoot: process.env.HOST_PROC || '/proc', gpuApps, containerNames });
}, 3000);

router.get('/memory', async (req, res) => {
  const info = await readMemory();
  if (!info) return res.status(503).json({ error: 'Cannot read /proc/meminfo' });
  res.json({ ...info, dropCaches: memory.readDropStatus(STATE_DIR) });
});

// Drops the page cache through the host (apply.py --drop-caches). The request carries
// a random id and nothing else; the host decides everything else.
router.post('/memory/drop-caches', (req, res) => {
  try {
    const id = memory.requestDrop(STATE_DIR);
    res.status(202).json({ id });
  } catch (err) {
    if (err.code === 'PENDING') return res.status(409).json({ error: err.message });
    res.status(500).json({ error: `Cannot write the request in ${STATE_DIR}: ${err.message}` });
  }
});

// Safe reboot (host waits for the GPU to be idle and cool). The body must say
// {"confirm": "reboot"} so that a stray POST cannot reboot the machine.
router.get('/reboot', (req, res) => {
  res.json(reboot.readRebootStatus(STATE_DIR));
});

router.post('/reboot', (req, res) => {
  if (!req.body || req.body.confirm !== 'reboot') {
    return res.status(400).json({ error: 'Missing confirmation ({"confirm": "reboot"})' });
  }
  try {
    const id = reboot.requestReboot(STATE_DIR);
    res.status(202).json({ id });
  } catch (err) {
    if (err.code === 'PENDING') return res.status(409).json({ error: err.message });
    res.status(500).json({ error: `Cannot write the request in ${STATE_DIR}: ${err.message}` });
  }
});

router.post('/reboot/cancel', (req, res) => {
  try {
    if (!reboot.cancelReboot(STATE_DIR)) return res.status(409).json({ error: 'No reboot in progress' });
    res.json({ cancelled: true });
  } catch (err) {
    res.status(500).json({ error: `Cannot write in ${STATE_DIR}: ${err.message}` });
  }
});

router.put('/state', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  for (const key of Object.keys(body)) {
    if (!BOUNDS[key]) return res.status(400).json({ error: `Unknown field: ${key}` });
    if (!BOUNDS[key](body[key])) return res.status(400).json({ error: `Invalid value for ${key}` });
  }
  if (body.swapDisabled === true) {
    const swap = readSwapActual();
    const threshold = 512 * 1024 * 1024;
    if (swap.swapUsedBytes !== null && swap.swapUsedBytes > threshold) {
      const usedGiB = (swap.swapUsedBytes / 1024 ** 3).toFixed(1);
      return res.status(409).json({
        error: `Swap in use: ${usedGiB} GiB > 512 MiB threshold; disabling swap now risks an OOM kill`,
      });
    }
  }
  const stored = { version: 1, ...readStored(), ...body, updatedAt: new Date().toISOString() };
  fs.writeFileSync(STATE_FILE, JSON.stringify(stored, null, 2));
  res.json(await buildFullState(stored));
});

router.post('/reapply', async (req, res) => {
  const stored = { version: 1, ...readStored(), updatedAt: new Date().toISOString() };
  fs.writeFileSync(STATE_FILE, JSON.stringify(stored, null, 2));
  res.json(await buildFullState(stored));
});

module.exports = router;
