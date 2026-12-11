// Telemetry history: one sample a minute appended to a JSON Lines file per UTC day
// (HISTORY_DIR, a named Docker volume), files older than RETENTION_DAYS deleted.
// GET /api/history?range=1h|6h|24h|7d&end=<ms> returns the window downsampled to at most
// MAX_POINTS buckets, each with the average and the maximum of every metric.
// Choice of Lionel (2026-12-11): JSONL files, no database, image stays on Node 20.
// Idea from MyDGX's historical telemetry (MIT), reimplemented.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const router = express.Router();

const HISTORY_DIR = () => process.env.HISTORY_DIR || '/data/history';
const INTERVAL_MS = 60 * 1000;
const RETENTION_DAYS = 7;
const MAX_POINTS = 360;
const RANGES = { '1h': 3600e3, '6h': 6 * 3600e3, '24h': 24 * 3600e3, '7d': 7 * 24 * 3600e3 };
// Metrics stored in every sample (null when the source is missing).
const FIELDS = ['cpu', 'mem', 'swap', 'gpuUtil', 'gpuTemp', 'gpuPower', 'gpuClock', 'hotC', 'netRx', 'netTx', 'diskR', 'diskW'];

const EXCLUDED_IFACE = (n) => n === 'lo' || /^(veth|br-|docker|virbr|tailscale)/.test(n);
const WHOLE_DISK = /^(nvme\d+n\d+|sd[a-z]+|vd[a-z]+|mmcblk\d+)$/;

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// --- counters (cumulative, turned into rates between two samples) ---

function parseCpu(text) {
  const m = (text || '').match(/^cpu\s+(.+)$/m);
  if (!m) return null;
  const v = m[1].trim().split(/\s+/).map(Number);
  const idle = (v[3] || 0) + (v[4] || 0); // idle + iowait
  const total = v.slice(0, 8).reduce((s, x) => s + (x || 0), 0);
  return { idle, total };
}

function parseNetDev(text) {
  let rx = 0;
  let tx = 0;
  let seen = false;
  for (const line of (text || '').split('\n').slice(2)) {
    const [name, rest] = line.split(':');
    if (!rest || EXCLUDED_IFACE(name.trim())) continue;
    const v = rest.trim().split(/\s+/).map(Number);
    rx += v[0] || 0;
    tx += v[8] || 0;
    seen = true;
  }
  return seen ? { rx, tx } : null;
}

function parseDiskstats(text) {
  let r = 0;
  let w = 0;
  let seen = false;
  for (const line of (text || '').split('\n')) {
    const v = line.trim().split(/\s+/);
    if (v.length < 10 || !WHOLE_DISK.test(v[2])) continue;
    r += Number(v[5]) * 512; // sectors read
    w += Number(v[9]) * 512; // sectors written
    seen = true;
  }
  return seen ? { r, w } : null;
}

function parseMeminfo(text) {
  const get = (k) => {
    const m = (text || '').match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'));
    return m ? Number(m[1]) * 1024 : null;
  };
  const total = get('MemTotal');
  const avail = get('MemAvailable');
  const swapT = get('SwapTotal');
  const swapF = get('SwapFree');
  return {
    mem: total && avail !== null ? ((total - avail) / total) * 100 : null,
    swap: swapT ? ((swapT - swapF) / swapT) * 100 : swapT === 0 ? 0 : null,
  };
}

function hottestZone(sysRoot) {
  const base = path.join(sysRoot, 'class/thermal');
  let max = null;
  let names = [];
  try {
    names = fs.readdirSync(base).filter((n) => n.startsWith('thermal_zone'));
  } catch {
    return null;
  }
  for (const n of names) {
    const t = Number(readText(path.join(base, n, 'temp')));
    if (Number.isFinite(t) && t > 0 && (max === null || t > max)) max = t;
  }
  return max === null ? null : max / 1000;
}

async function readGpu() {
  try {
    const { stdout } = await execFileAsync('nvidia-smi', [
      '-i', '0', '--query-gpu=utilization.gpu,temperature.gpu,power.draw,clocks.gr', '--format=csv,noheader,nounits',
    ], { timeout: 10000 });
    const n = stdout.trim().split(',').map((s) => parseFloat(s));
    const f = (x) => (Number.isFinite(x) ? x : null);
    return { gpuUtil: f(n[0]), gpuTemp: f(n[1]), gpuPower: f(n[2]), gpuClock: f(n[3]) };
  } catch {
    return { gpuUtil: null, gpuTemp: null, gpuPower: null, gpuClock: null };
  }
}

function readCounters({ procRoot = '/proc', netDev = '/proc/1/net/dev' } = {}) {
  return {
    cpu: parseCpu(readText(path.join(procRoot, 'stat'))),
    net: parseNetDev(readText(netDev)),
    disk: parseDiskstats(readText(path.join(procRoot, 'diskstats'))),
  };
}

const round = (v, d = 1) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

// Pure: two counter snapshots + gauges -> one sample. Rates are per second.
function buildSample(t, prev, cur, gauges) {
  const dt = prev ? (t - prev.t) / 1000 : 0;
  const rate = (a, b) => (dt > 0 && a !== undefined && b !== undefined && b >= a ? (b - a) / dt : null);
  let cpu = null;
  if (prev && prev.cpu && cur.cpu && cur.cpu.total > prev.cpu.total) {
    const total = cur.cpu.total - prev.cpu.total;
    cpu = ((total - (cur.cpu.idle - prev.cpu.idle)) / total) * 100;
  }
  return {
    t,
    cpu: round(cpu),
    mem: round(gauges.mem),
    swap: round(gauges.swap),
    gpuUtil: round(gauges.gpuUtil, 0),
    gpuTemp: round(gauges.gpuTemp, 0),
    gpuPower: round(gauges.gpuPower),
    gpuClock: round(gauges.gpuClock, 0),
    hotC: round(gauges.hotC),
    netRx: round(rate(prev?.net?.rx, cur.net?.rx), 0),
    netTx: round(rate(prev?.net?.tx, cur.net?.tx), 0),
    diskR: round(rate(prev?.disk?.r, cur.disk?.r), 0),
    diskW: round(rate(prev?.disk?.w, cur.disk?.w), 0),
  };
}

const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
const fileFor = (dir, day) => path.join(dir, `telemetry-${day}.jsonl`);

function append(dir, sample) {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(fileFor(dir, dayKey(sample.t)), `${JSON.stringify(sample)}\n`);
}

// Deletes day files entirely older than the retention window (keeps today + 7 full days).
function purge(dir, now) {
  const oldest = dayKey(now - RETENTION_DAYS * 24 * 3600e3);
  let removed = 0;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  for (const n of names) {
    const m = n.match(/^telemetry-(\d{4}-\d{2}-\d{2})\.jsonl$/);
    if (m && m[1] < oldest) {
      fs.rmSync(path.join(dir, n), { force: true });
      removed += 1;
    }
  }
  return removed;
}

function readWindow(dir, start, end) {
  const out = [];
  for (let d = Date.parse(`${dayKey(start)}T00:00:00Z`); d <= end; d += 24 * 3600e3) {
    const text = readText(fileFor(dir, dayKey(d)));
    if (!text) continue;
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const s = JSON.parse(line);
        if (s && Number.isFinite(s.t) && s.t >= start && s.t <= end) out.push(s);
      } catch {
        /* a line cut by a crash: skip it */
      }
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

// Buckets of equal duration; each keeps avg and max of every field (nulls ignored).
function downsample(samples, start, end, maxPoints = MAX_POINTS) {
  const step = Math.max(INTERVAL_MS, Math.ceil((end - start) / maxPoints));
  const buckets = new Map();
  for (const s of samples) {
    const k = Math.floor((s.t - start) / step);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(s);
  }
  const points = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([k, list]) => {
    const p = { t: start + k * step + Math.floor(step / 2) };
    for (const f of FIELDS) {
      const v = list.map((s) => s[f]).filter((x) => x !== null && x !== undefined && Number.isFinite(x));
      p[f] = v.length ? round(v.reduce((a, b) => a + b, 0) / v.length, 2) : null;
      p[`${f}Max`] = v.length ? Math.max(...v) : null;
    }
    return p;
  });
  const summary = {};
  for (const f of FIELDS) {
    const v = samples.map((s) => s[f]).filter((x) => x !== null && x !== undefined && Number.isFinite(x));
    summary[f] = v.length ? { avg: round(v.reduce((a, b) => a + b, 0) / v.length, 2), max: Math.max(...v) } : null;
  }
  return { step, points, summary };
}

function query(dir, range, endParam, now = Date.now()) {
  const span = RANGES[range];
  if (!span) return null;
  const end = Math.min(Number.isFinite(endParam) ? endParam : now, now);
  const start = end - span;
  const samples = readWindow(dir, start, end);
  // Oldest sample on disk, so the UI knows how far back "earlier" can go.
  let oldest = null;
  try {
    const first = fs.readdirSync(dir).filter((n) => /^telemetry-.*\.jsonl$/.test(n)).sort()[0];
    if (first) oldest = readWindow(dir, Date.parse(`${first.slice(10, 20)}T00:00:00Z`), now)[0]?.t ?? null;
  } catch {
    /* no history yet */
  }
  return { range, start, end, intervalMs: INTERVAL_MS, samples: samples.length, oldest, ...downsample(samples, start, end) };
}

// --- background sampler, started by index.js ---
let prev = null;
let timer = null;

async function tick({ dir = HISTORY_DIR(), sysRoot = process.env.HOST_SYS || '/host/sys', procRoot = process.env.HOST_PROC || '/proc' } = {}) {
  const t = Date.now();
  const counters = readCounters({ procRoot, netDev: process.env.HOST_NET_DEV || '/proc/1/net/dev' });
  const gauges = { ...parseMeminfo(readText(path.join(procRoot, 'meminfo'))), ...(await readGpu()), hotC: hottestZone(sysRoot) };
  const cur = { t, ...counters };
  // The first tick only primes the counters: rates need two snapshots.
  if (prev) {
    try {
      append(dir, buildSample(t, prev, cur, gauges));
      purge(dir, t);
    } catch (err) {
      console.error(`[history] cannot write to ${dir}: ${err.message}`);
    }
  }
  prev = cur;
}

function start() {
  if (timer || process.env.HISTORY_DISABLED === '1') return;
  tick();
  timer = setInterval(() => tick().catch(() => {}), INTERVAL_MS);
  timer.unref();
}

router.get('/', (req, res) => {
  const range = typeof req.query.range === 'string' ? req.query.range : '1h';
  const end = req.query.end !== undefined ? Number(req.query.end) : undefined;
  const r = query(HISTORY_DIR(), range, end);
  if (!r) return res.status(400).json({ error: `range must be one of ${Object.keys(RANGES).join(', ')}` });
  res.json(r);
});

module.exports = {
  router, start, buildSample, downsample, query, purge, append, parseCpu, parseNetDev, parseDiskstats, parseMeminfo, FIELDS, RANGES,
};
