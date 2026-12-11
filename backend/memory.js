// Unified memory view of the GB10: CPU and GPU share the same LPDDR5X, so "GPU memory"
// is just host RAM that the NVIDIA driver handed to a CUDA process. One bar splits
// MemTotal into: each CUDA process (nvidia-smi --query-compute-apps), everything else
// in use, page cache the kernel can reclaim, and truly free memory.
//
// Page cache counts as "available" for the kernel but CUDA allocators on the GB10 do
// not reclaim it eagerly: a large model can fail to load while MemAvailable looks
// fine. Hence the "drop page cache" action, which is applied by the host
// (apply.py --drop-caches through gb10-drop-caches.path), never by this container.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DROP_REQUEST = 'drop-caches.request';
const DROP_RESULT = 'drop-caches.result';
// A request older than this was never picked up: the path unit is not installed.
const DROP_STUCK_MS = 2 * 60 * 1000;
const TOP_PROCESSES = 8;

// "MemTotal:  128000000 kB" -> { MemTotal: bytes }
function parseMeminfo(text) {
  const out = {};
  for (const line of (text || '').split('\n')) {
    const m = line.match(/^(\w+(?:\(\w+\))?):\s+(\d+)(?:\s+kB)?$/);
    if (m) out[m[1]] = parseInt(m[2], 10) * (line.endsWith('kB') ? 1024 : 1);
  }
  return out;
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// "pid, process_name, used_memory" in MiB, as printed by nvidia-smi with nounits.
function parseComputeApps(stdout) {
  const apps = [];
  for (const line of (stdout || '').trim().split('\n').filter(Boolean)) {
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 3) continue;
    const pid = parseInt(parts[0], 10);
    const mib = parseFloat(parts[parts.length - 1]);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isFinite(mib)) continue;
    apps.push({ pid, name: parts.slice(1, -1).join(','), bytes: Math.round(mib * 1024 * 1024) });
  }
  return apps;
}

function containerIdOf(procRoot, pid) {
  const cgroup = readText(path.join(procRoot, String(pid), 'cgroup')) || '';
  const m = cgroup.match(/docker-([a-f0-9]{64})\.scope/) || cgroup.match(/docker\/([a-f0-9]{64})/);
  return m ? m[1] : null;
}

function processName(procRoot, pid) {
  const comm = readText(path.join(procRoot, String(pid), 'comm'));
  return comm ? comm.trim() : null;
}

// Top processes by resident memory, from /proc/<pid>/status (the container runs with pid: host).
function topProcesses(procRoot, limit) {
  let pids;
  try {
    pids = fs.readdirSync(procRoot).filter((n) => /^\d+$/.test(n));
  } catch {
    return [];
  }
  const out = [];
  for (const pid of pids) {
    const status = readText(path.join(procRoot, pid, 'status'));
    if (!status) continue;
    const rss = status.match(/^VmRSS:\s+(\d+) kB/m);
    if (!rss) continue; // kernel threads
    const name = status.match(/^Name:\s+(.*)$/m);
    out.push({ pid: parseInt(pid, 10), name: name ? name[1].trim() : null, rssBytes: parseInt(rss[1], 10) * 1024 });
  }
  return out.sort((a, b) => b.rssBytes - a.rssBytes).slice(0, limit);
}

function readMemory({ procRoot = '/proc', gpuApps = [], containerNames = new Map() } = {}) {
  const mi = parseMeminfo(readText(path.join(procRoot, 'meminfo')));
  if (!mi.MemTotal) return null;
  const total = mi.MemTotal;
  const free = mi.MemFree ?? 0;
  const available = mi.MemAvailable ?? free;
  const used = Math.max(0, total - available);
  // MemAvailable can dip below MemFree (watermarks), so free is capped to it and
  // the segments still add up to MemTotal exactly.
  const freeSeg = Math.min(free, available);
  // What the kernel would give back: the share of MemAvailable that is not already free.
  const reclaimable = available - freeSeg;

  const processes = gpuApps.map((a) => {
    const id = containerIdOf(procRoot, a.pid);
    return {
      pid: a.pid,
      name: processName(procRoot, a.pid) || a.name || `pid ${a.pid}`,
      container: id ? containerNames.get(id) || id.slice(0, 12) : null,
      gpuBytes: a.bytes,
    };
  });
  const gpuTotal = processes.reduce((s, p) => s + p.gpuBytes, 0);
  // nvidia-smi can report more than "used" (shared mappings counted twice): the bar then
  // scales the CUDA segments down to "used" so it never overflows MemTotal.
  const scale = gpuTotal > used ? used / gpuTotal : 1;

  return {
    totalBytes: total,
    usedBytes: used,
    availableBytes: available,
    freeBytes: free,
    reclaimableBytes: reclaimable,
    cachedBytes: (mi.Cached ?? 0) + (mi.Buffers ?? 0),
    shmemBytes: mi.Shmem ?? null,
    swapTotalBytes: mi.SwapTotal ?? null,
    swapUsedBytes: mi.SwapTotal != null && mi.SwapFree != null ? mi.SwapTotal - mi.SwapFree : null,
    gpuProcesses: processes,
    // The bar: CUDA processes + the rest of "used" + reclaimable cache + free = MemTotal.
    // CUDA allocations live in driver memory, not in RSS: they are part of "used" but not
    // of any process's VmRSS, hence the subtraction.
    segments: [
      ...processes.map((p) => ({
        kind: 'gpu',
        label: p.container ? `${p.name} (${p.container})` : p.name,
        bytes: Math.floor(p.gpuBytes * scale),
      })),
      { kind: 'other', label: 'System and other processes', bytes: Math.max(0, used - gpuTotal) },
      { kind: 'cache', label: 'Reclaimable cache', bytes: reclaimable },
      { kind: 'free', label: 'Free', bytes: freeSeg },
    ],
    topProcesses: topProcesses(procRoot, TOP_PROCESSES),
  };
}

function readDropStatus(stateDir, now = Date.now()) {
  let pendingSince = null;
  try {
    pendingSince = fs.statSync(path.join(stateDir, DROP_REQUEST)).mtimeMs;
  } catch {
    /* no request waiting */
  }
  let last = null;
  try {
    const r = JSON.parse(fs.readFileSync(path.join(stateDir, DROP_RESULT), 'utf8'));
    if (r && typeof r === 'object') {
      last = {
        id: typeof r.id === 'string' ? r.id : null,
        at: typeof r.at === 'string' ? r.at : null,
        status: typeof r.status === 'string' ? r.status : null,
        detail: typeof r.detail === 'string' ? r.detail : null,
        dryRun: r.dryRun === true,
        freedBytes: Number.isInteger(r.freedBytes) ? r.freedBytes : null,
      };
    }
  } catch {
    /* never run */
  }
  return {
    pending: pendingSince !== null,
    // Still there after 2 min: nothing on the host is watching for it.
    stuck: pendingSince !== null && now - pendingSince > DROP_STUCK_MS,
    last,
  };
}

// Writes the request atomically. Returns its id, or throws { code: 'PENDING' }.
function requestDrop(stateDir, now = Date.now()) {
  const status = readDropStatus(stateDir, now);
  if (status.pending && !status.stuck) {
    const err = new Error('A page cache drop is already pending');
    err.code = 'PENDING';
    throw err;
  }
  const id = crypto.randomUUID();
  const target = path.join(stateDir, DROP_REQUEST);
  const tmp = path.join(stateDir, `.${DROP_REQUEST}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify({ id, requestedAt: new Date(now).toISOString() })}\n`);
  fs.renameSync(tmp, target);
  return id;
}

module.exports = { parseMeminfo, parseComputeApps, readMemory, readDropStatus, requestDrop };
