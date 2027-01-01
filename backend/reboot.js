// Safe reboot, requested from the app (button + confirmation). Same one-way pipeline as the
// page cache drop: the app only drops a request file with a random id in /etc/gb10-tuning;
// on the host, gb10-reboot.path runs "gb10-apply.py --reboot" (root), which deletes the
// request, waits for the GPU to be idle and cool (at most 5 min), then runs systemctl reboot.
// Progress comes back in reboot.result; reboot.cancel aborts while the host is waiting.
// Shutdown works the same with its own files (poweroff.*) and unit (gb10-poweroff.path): an
// older host script can then never mistake a shutdown for a reboot.
// Idea from MyDGX's gb10-safe-reboot.sh (MIT), reimplemented.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KINDS = ['reboot', 'poweroff'];
// A request nobody picked up after 2 min: the host path unit is not installed.
const STUCK_MS = 2 * 60 * 1000;
// The host rewrites the result every 5 s while waiting; older than this, it is not running.
const WAITING_FRESH_MS = 60 * 1000;
const STATUSES = new Set(['waiting', 'rebooting', 'stopping', 'cancelled', 'skipped', 'failed', 'done']);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function mtime(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function readPowerStatus(stateDir, kind, now = Date.now()) {
  const pendingSince = mtime(path.join(stateDir, `${kind}.request`));
  let last = null;
  try {
    const r = JSON.parse(fs.readFileSync(path.join(stateDir, `${kind}.result`), 'utf8'));
    if (r && typeof r === 'object' && STATUSES.has(r.status)) {
      const gpu = r.gpu && typeof r.gpu === 'object'
        ? { util: num(r.gpu.util), tempC: num(r.gpu.tempC), powerW: num(r.gpu.powerW) }
        : null;
      last = {
        id: typeof r.id === 'string' ? r.id : null,
        status: r.status,
        detail: typeof r.detail === 'string' ? r.detail : null,
        updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null,
        waitedS: Number.isInteger(r.waitedS) ? r.waitedS : null,
        dryRun: r.dryRun === true,
        gpu,
      };
    }
  } catch {
    /* never requested */
  }
  const updated = last && Date.parse(last.updatedAt);
  return {
    pending: pendingSince !== null,
    stuck: pendingSince !== null && now - pendingSince > STUCK_MS,
    // The host is between "request taken" and "reboot": the cancel button makes sense.
    waiting: !!last && last.status === 'waiting' && Number.isFinite(updated) && now - updated < WAITING_FRESH_MS,
    last,
  };
}

function writeAtomic(dir, name, content) {
  const tmp = path.join(dir, `.${name}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, path.join(dir, name));
}

// Returns the request id, or throws { code: 'PENDING' } when one is already in progress.
function requestPower(stateDir, kind, now = Date.now()) {
  for (const k of KINDS) {
    const s = readPowerStatus(stateDir, k, now);
    if ((s.pending && !s.stuck) || s.waiting) {
      const err = new Error(`A ${k === 'reboot' ? 'reboot' : 'shutdown'} is already in progress`);
      err.code = 'PENDING';
      throw err;
    }
  }
  const id = crypto.randomUUID();
  writeAtomic(stateDir, `${kind}.request`, `${JSON.stringify({ id, requestedAt: new Date(now).toISOString() })}\n`);
  return id;
}

// Not taken yet: the request is simply removed. Taken: the host sees reboot.cancel at its
// next sample (5 s). Returns false when there is nothing to cancel.
function cancelPower(stateDir, kind, now = Date.now()) {
  const s = readPowerStatus(stateDir, kind, now);
  let done = false;
  if (s.pending) {
    try {
      fs.unlinkSync(path.join(stateDir, `${kind}.request`));
      done = true;
    } catch {
      /* the host took it in between: fall through to the cancel file */
    }
  }
  if (s.waiting || (s.pending && !done)) {
    writeAtomic(stateDir, `${kind}.cancel`, `${new Date(now).toISOString()}\n`);
    done = true;
  }
  return done;
}

// One summary of both for the Cluster page: what is in progress, or how the last one ended.
function powerSummary(stateDir, now = Date.now()) {
  const all = KINDS.map((kind) => ({ kind, ...readPowerStatus(stateDir, kind, now) }));
  const current = all.find((s) => s.waiting) || all.find((s) => s.pending);
  const latest = current || all.filter((s) => s.last).sort((a, b) => Date.parse(b.last.updatedAt) - Date.parse(a.last.updatedAt))[0];
  if (!latest) return null;
  return {
    kind: latest.kind,
    state: latest.waiting ? 'waiting' : latest.stuck ? 'stuck' : latest.pending ? 'pending' : latest.last.status,
    detail: latest.pending && !latest.waiting ? null : latest.last.detail,
    ageSeconds: latest.last && !latest.pending ? Math.max(0, Math.round((now - Date.parse(latest.last.updatedAt)) / 1000)) : 0,
  };
}

const readRebootStatus = (stateDir, now) => readPowerStatus(stateDir, 'reboot', now);
const requestReboot = (stateDir, now) => requestPower(stateDir, 'reboot', now);
const cancelReboot = (stateDir, now) => cancelPower(stateDir, 'reboot', now);

module.exports = { KINDS, readPowerStatus, requestPower, cancelPower, powerSummary, readRebootStatus, requestReboot, cancelReboot };
