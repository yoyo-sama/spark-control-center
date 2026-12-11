// Safe reboot, requested from the app (button + confirmation). Same one-way pipeline as the
// page cache drop: the app only drops a request file with a random id in /etc/gb10-tuning;
// on the host, gb10-reboot.path runs "gb10-apply.py --reboot" (root), which deletes the
// request, waits for the GPU to be idle and cool (at most 5 min), then runs systemctl reboot.
// Progress comes back in reboot.result; reboot.cancel aborts while the host is waiting.
// Idea from MyDGX's gb10-safe-reboot.sh (MIT), reimplemented.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const REQUEST = 'reboot.request';
const RESULT = 'reboot.result';
const CANCEL = 'reboot.cancel';
// A request nobody picked up after 2 min: the host path unit is not installed.
const STUCK_MS = 2 * 60 * 1000;
// The host rewrites the result every 5 s while waiting; older than this, it is not running.
const WAITING_FRESH_MS = 60 * 1000;
const STATUSES = new Set(['waiting', 'rebooting', 'cancelled', 'skipped', 'failed', 'done']);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function mtime(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function readRebootStatus(stateDir, now = Date.now()) {
  const pendingSince = mtime(path.join(stateDir, REQUEST));
  let last = null;
  try {
    const r = JSON.parse(fs.readFileSync(path.join(stateDir, RESULT), 'utf8'));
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
function requestReboot(stateDir, now = Date.now()) {
  const s = readRebootStatus(stateDir, now);
  if ((s.pending && !s.stuck) || s.waiting) {
    const err = new Error('A reboot is already in progress');
    err.code = 'PENDING';
    throw err;
  }
  const id = crypto.randomUUID();
  writeAtomic(stateDir, REQUEST, `${JSON.stringify({ id, requestedAt: new Date(now).toISOString() })}\n`);
  return id;
}

// Not taken yet: the request is simply removed. Taken: the host sees reboot.cancel at its
// next sample (5 s). Returns false when there is nothing to cancel.
function cancelReboot(stateDir, now = Date.now()) {
  const s = readRebootStatus(stateDir, now);
  let done = false;
  if (s.pending) {
    try {
      fs.unlinkSync(path.join(stateDir, REQUEST));
      done = true;
    } catch {
      /* the host took it in between: fall through to the cancel file */
    }
  }
  if (s.waiting || (s.pending && !done)) {
    writeAtomic(stateDir, CANCEL, `${new Date(now).toISOString()}\n`);
    done = true;
  }
  return done;
}

module.exports = { readRebootStatus, requestReboot, cancelReboot };
