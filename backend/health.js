// Platform health: one list of checks, each ok / warning / critical / unknown.
// Two sources:
// - read here: kernel, DGX OS, nvidia-smi (driver + CUDA driver API), the loaded nvidia
//   module (/host/sys/module/nvidia/version), Docker runtimes (nvidia-container-toolkit);
// - read from /var/lib/spark-control-center/health.json, written by the host's
//   dgx-health.timer (host/dgx-health/): Xid errors, DKMS, reboot-required, failed units,
//   dpkg --audit, toolkit versions. Those need root (journalctl -k, dkms) or host paths.
// Idea from MyDGX's System > Platform / Health Center (MIT), reimplemented.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const Docker = require('dockerode');
const { memo } = require('./metrics');
const { getOsInfo, readDgxRelease } = require('./machine');

const execFileAsync = promisify(execFile);
const router = express.Router();
const docker = new Docker({ socketPath: '/var/run/docker.sock' });

const HEALTH_FILE = () => process.env.DGX_HEALTH_JSON || '/var/lib/spark-control-center/health.json';
const STALE_MS = 60 * 60 * 1000; // timer runs every 15 min
// Xid codes that mean hardware or firmware trouble rather than an application fault
// (NVIDIA Xid catalog): 48 DBE ECC, 63/64 ECC page retirement, 74 NVLink, 79 fallen off
// the bus, 92/94/95 ECC, 119/120 GSP RPC timeout / error.
const SERIOUS_XID = new Set([48, 63, 64, 74, 79, 92, 94, 95, 119, 120]);
const INSTALL_HINT = 'install the dgx-health timer on the host (README, “Platform health”)';

function readSnapshot(file = HEALTH_FILE()) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    return d && typeof d === 'object' ? d : null;
  } catch {
    return null;
  }
}

// `nvidia-smi` (no arguments) header: "Driver Version: 580.95.05   CUDA Version: 13.0".
// On failure its message ("Failed to initialize NVML: Driver/library version mismatch")
// is the most useful thing to show.
async function readSmi() {
  try {
    const { stdout } = await execFileAsync('nvidia-smi', [], { timeout: 10000 });
    return {
      ok: true,
      driver: stdout.match(/Driver Version:\s*([\d.]+)/)?.[1] || null,
      cuda: stdout.match(/CUDA Version:\s*([\d.]+)/)?.[1] || null,
    };
  } catch (err) {
    const msg = `${err.stdout || ''}${err.stderr || ''}`.trim().split('\n')[0] || err.message;
    return { ok: false, error: err.code === 'ENOENT' ? 'nvidia-smi not found' : msg };
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

async function readRuntimes() {
  try {
    const info = await docker.info();
    return {
      names: Object.keys(info.Runtimes || {}),
      // Docker can also hand out the GPU through CDI, with no "nvidia" runtime (API 1.50+).
      cdi: (info.DiscoveredDevices || []).some((d) => /^nvidia\.com\/gpu/.test(d.ID || '')),
    };
  } catch {
    return null;
  }
}

const check = (group, id, label, status, value, detail = null) => ({ group, id, label, status, value, detail });

function snapshotCheck(snapshot, group, id, label, fn) {
  if (!snapshot) return check(group, id, label, 'unknown', 'N/A', `Not collected: ${INSTALL_HINT}.`);
  return fn();
}

// Pure: facts in, checks out. Every fact can be null (source unavailable).
function buildChecks({ kernel, osPretty, dgx, smi, moduleVersion, runtimes, gpuInContainer = false, snapshot, now = Date.now() }) {
  const checks = [];
  const generated = snapshot ? Date.parse(snapshot.generatedAt) : NaN;

  // Platform
  checks.push(check('Platform', 'os', 'Operating system', osPretty || dgx ? 'ok' : 'unknown',
    [dgx?.DGX_PRETTY_NAME || dgx?.DGX_NAME, dgx?.DGX_SWBUILD_VERSION, osPretty].filter(Boolean).join(' · ') || 'N/A',
    dgx?.DGX_OTA_VERSION ? `OTA ${dgx.DGX_OTA_VERSION}${dgx.DGX_OTA_DATE ? ` (${dgx.DGX_OTA_DATE})` : ''}` : null));
  checks.push(check('Platform', 'kernel', 'Kernel', kernel ? 'ok' : 'unknown', kernel || 'N/A'));

  // NVIDIA stack
  if (!smi.ok) {
    checks.push(check('NVIDIA', 'driver', 'Driver', 'critical', 'nvidia-smi failed', smi.error));
  } else if (moduleVersion && smi.driver && moduleVersion !== smi.driver) {
    checks.push(check('NVIDIA', 'driver', 'Driver', 'warning', `${smi.driver} (loaded module ${moduleVersion})`,
      'The driver packages were updated but the running kernel module is older: reboot to load it.'));
  } else {
    checks.push(check('NVIDIA', 'driver', 'Driver', smi.driver ? 'ok' : 'unknown', smi.driver || 'N/A'));
  }
  const toolkit = snapshot?.cudaToolkit;
  checks.push(check('NVIDIA', 'cuda', 'CUDA', smi.cuda ? 'ok' : 'unknown',
    `driver API ${smi.cuda || 'N/A'}${toolkit ? ` · toolkit ${toolkit}` : ''}`));
  if (runtimes === null) {
    checks.push(check('NVIDIA', 'container-runtime', 'Container GPU runtime', 'unknown', 'N/A', 'Docker socket unavailable.'));
  } else {
    const has = runtimes.names.includes('nvidia');
    // This app's own container seeing the GPU is the best proof that containers can.
    const works = has || runtimes.cdi || gpuInContainer;
    const ctk = snapshot?.containerToolkit;
    checks.push(check('NVIDIA', 'container-runtime', 'Container GPU runtime', works ? 'ok' : 'warning',
      works ? `${has ? 'nvidia runtime' : runtimes.cdi ? 'CDI' : 'GPU visible in containers'}${ctk ? ` · toolkit ${ctk}` : ''}` : 'no GPU access found',
      works ? null : 'Docker has neither an "nvidia" runtime nor an NVIDIA CDI device: containers cannot use the GPU. Reinstall nvidia-container-toolkit, then sudo nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker.'));
  }
  checks.push(snapshotCheck(snapshot, 'NVIDIA', 'xid', 'Xid errors (7 days)', () => {
    const x = snapshot.xid;
    if (!x) return check('NVIDIA', 'xid', 'Xid errors (7 days)', 'unknown', 'N/A', 'journalctl unavailable on the host.');
    if (!x.count) return check('NVIDIA', 'xid', 'Xid errors (7 days)', 'ok', 'none');
    const codes = Object.entries(x.codes || {}).map(([c, n]) => `Xid ${c} × ${n}`).join(', ');
    const serious = Object.keys(x.codes || {}).some((c) => SERIOUS_XID.has(Number(c)));
    const last = Array.isArray(x.recent) && x.recent.length ? x.recent[x.recent.length - 1] : null;
    return check('NVIDIA', 'xid', 'Xid errors (7 days)', serious ? 'critical' : 'warning', `${x.count} (${codes})`,
      `${serious ? 'Includes a hardware/firmware Xid. ' : 'Usually an application fault (bad memory access, killed job). '}` +
      (last ? `Last: ${last.time}, Xid ${last.code}${last.detail ? ` (${last.detail})` : ''}.` : ''));
  }));
  checks.push(snapshotCheck(snapshot, 'NVIDIA', 'dkms', 'DKMS modules', () => {
    const mods = snapshot.dkms;
    if (!mods) return check('NVIDIA', 'dkms', 'DKMS modules', 'ok', 'dkms not installed', 'Modules ship prebuilt with the kernel.');
    if (!mods.length) return check('NVIDIA', 'dkms', 'DKMS modules', 'ok', 'none registered');
    const bad = mods.filter((m) => !/^installed$/i.test(m.status || ''));
    const list = (ms) => ms.map((m) => `${m.module} ${m.version || ''} (${m.kernel || '?'}): ${m.status}`).join('; ');
    return bad.length
      ? check('NVIDIA', 'dkms', 'DKMS modules', 'warning', `${bad.length} not installed`, `${list(bad)}. A kernel update may need sudo dkms autoinstall, or a reboot.`)
      : check('NVIDIA', 'dkms', 'DKMS modules', 'ok', `${mods.length} installed`, list(mods));
  }));

  // System
  checks.push(snapshotCheck(snapshot, 'System', 'reboot', 'Reboot required', () => {
    const r = snapshot.reboot || {};
    return r.required
      ? check('System', 'reboot', 'Reboot required', 'warning', 'yes',
        r.packages?.length ? `Requested by ${r.packages.join(', ')}.` : 'Requested by an update.')
      : check('System', 'reboot', 'Reboot required', 'ok', 'no');
  }));
  checks.push(snapshotCheck(snapshot, 'System', 'failed-units', 'Failed services', () => {
    const u = snapshot.failedUnits;
    if (!u) return check('System', 'failed-units', 'Failed services', 'unknown', 'N/A');
    return u.length
      ? check('System', 'failed-units', 'Failed services', 'warning', String(u.length), `${u.join(', ')}. See systemctl status <unit>.`)
      : check('System', 'failed-units', 'Failed services', 'ok', 'none');
  }));
  checks.push(snapshotCheck(snapshot, 'System', 'dpkg', 'Package database', () => {
    const a = snapshot.dpkgAudit;
    if (!a) return check('System', 'dpkg', 'Package database', 'unknown', 'N/A');
    return a.length
      ? check('System', 'dpkg', 'Package database', 'warning', 'half-installed packages', `${a.slice(0, 3).join(' ')} Fix with sudo dpkg --configure -a.`)
      : check('System', 'dpkg', 'Package database', 'ok', 'consistent');
  }));

  return {
    driver: smi.ok ? smi.driver : null,
    checks,
    snapshot: {
      installed: snapshot !== null,
      generatedAt: Number.isFinite(generated) ? new Date(generated).toISOString() : null,
      stale: snapshot !== null && (!Number.isFinite(generated) || now - generated > STALE_MS),
    },
  };
}

async function collect() {
  const osInfo = getOsInfo();
  const dgx = readDgxRelease(process.env.DGX_RELEASE_FILE || '/etc/dgx-release');
  const [smi, runtimes] = await Promise.all([readSmi(), readRuntimes()]);
  return buildChecks({
    kernel: osInfo.kernel,
    osPretty: osInfo.distro,
    dgx: dgx.ok ? dgx.fields : null,
    smi,
    moduleVersion: readText(path.join(process.env.HOST_SYS || '/host/sys', 'module/nvidia/version')),
    runtimes,
    gpuInContainer: smi.ok && fs.existsSync('/.dockerenv'),
    snapshot: readSnapshot(),
  });
}

const collectMemo = memo(collect, 10000);

router.get('/', async (req, res) => {
  try {
    res.json(await collectMemo());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = { router, buildChecks, collect: collectMemo };
