// node --test backend/history.test.js
// Pure parts (parsers, sample, downsample) and the JSONL files in a tmpdir. No sampler timer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const h = require('./history');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'history-test-'));
const MIN = 60e3;

test('parsers: /proc/stat, net/dev without virtual interfaces, whole disks only, meminfo', () => {
  assert.deepStrictEqual(h.parseCpu('cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2'), { idle: 850, total: 1000 });
  const net = [
    'Inter-|   Receive', ' face |bytes packets',
    '    lo: 999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0',
    'enP7s7: 1000 5 0 0 0 0 0 0 2000 5 0 0 0 0 0 0',
    'veth12: 5000 5 0 0 0 0 0 0 5000 5 0 0 0 0 0 0',
    'wlP9s9: 10 1 0 0 0 0 0 0 20 1 0 0 0 0 0 0',
  ].join('\n');
  assert.deepStrictEqual(h.parseNetDev(net), { rx: 1010, tx: 2020 });
  const disk = [
    ' 259       0 nvme0n1 100 0 2000 0 50 0 4000 0 0 0 0',
    ' 259       1 nvme0n1p1 100 0 2000 0 50 0 4000 0 0 0 0',
    '   7       0 loop0 1 0 8 0 0 0 0 0 0 0 0',
  ].join('\n');
  assert.deepStrictEqual(h.parseDiskstats(disk), { r: 2000 * 512, w: 4000 * 512 });
  const mi = h.parseMeminfo('MemTotal: 1000 kB\nMemAvailable: 250 kB\nSwapTotal: 100 kB\nSwapFree: 75 kB\n');
  assert.deepStrictEqual(mi, { mem: 75, swap: 25 });
  assert.strictEqual(h.parseMeminfo('MemTotal: 1 kB\nMemAvailable: 1 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB').swap, 0);
});

test('buildSample turns counters into per-second rates and CPU percent', () => {
  const prev = { t: 0, cpu: { idle: 800, total: 1000 }, net: { rx: 0, tx: 0 }, disk: { r: 0, w: 0 } };
  const cur = { t: MIN, cpu: { idle: 830, total: 1100 }, net: { rx: 6000, tx: 600 }, disk: { r: 60e6, w: 0 } };
  const s = h.buildSample(MIN, prev, cur, { mem: 50.04, swap: 0, gpuUtil: 97.6, gpuTemp: 71, gpuPower: 48.25, gpuClock: 2100, hotC: 74.123 });
  assert.deepStrictEqual(s, {
    t: MIN, cpu: 70, mem: 50, swap: 0, gpuUtil: 98, gpuTemp: 71, gpuPower: 48.3, gpuClock: 2100, hotC: 74.1,
    netRx: 100, netTx: 10, diskR: 1e6, diskW: 0,
  });
  // counter reset (reboot of an interface): no negative rate
  const reset = h.buildSample(MIN, prev, { ...cur, net: { rx: -1, tx: 0 } }, {});
  assert.strictEqual(reset.netRx, null);
  assert.strictEqual(h.buildSample(MIN, null, cur, {}).cpu, null);
});

test('downsample keeps avg and max per bucket, ignores nulls', () => {
  const samples = [0, 1, 2, 3].map((i) => ({ t: i * MIN, cpu: i * 10, gpuPower: i === 3 ? null : 40 + i }));
  const r = h.downsample(samples, 0, 4 * MIN, 2);
  assert.strictEqual(r.step, 2 * MIN);
  assert.strictEqual(r.points.length, 2);
  assert.strictEqual(r.points[0].cpu, 5);
  assert.strictEqual(r.points[0].cpuMax, 10);
  assert.strictEqual(r.points[1].gpuPower, 42);
  assert.strictEqual(r.points[1].netRx, null);
  assert.deepStrictEqual(r.summary.cpu, { avg: 15, max: 30 });
  assert.strictEqual(r.summary.netRx, null);
});

test('append + query across a day boundary, end clamped to now, bad range refused', () => {
  const dir = tmp();
  const base = Date.parse('2026-12-10T23:30:00Z');
  for (let i = 0; i < 60; i += 1) h.append(dir, { t: base + i * MIN, cpu: i });
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['telemetry-2026-12-10.jsonl', 'telemetry-2026-12-11.jsonl']);
  fs.appendFileSync(path.join(dir, 'telemetry-2026-12-11.jsonl'), '{"t": broken\n');
  const now = base + 59 * MIN;
  const r = h.query(dir, '1h', undefined, now);
  assert.strictEqual(r.samples, 60);
  assert.strictEqual(r.oldest, base);
  assert.strictEqual(r.summary.cpu.max, 59);
  const earlier = h.query(dir, '1h', now - 30 * MIN, now);
  assert.strictEqual(earlier.samples, 30); // base .. base + 29 min
  assert.strictEqual(h.query(dir, '1h', now + 10 * 3600e3, now).end, now);
  assert.strictEqual(h.query(dir, '2y', undefined, now), null);
});

test('purge removes day files older than 7 days, keeps the rest', () => {
  const dir = tmp();
  for (const d of ['2026-12-01', '2026-12-03', '2026-12-04', '2026-12-11']) fs.writeFileSync(path.join(dir, `telemetry-${d}.jsonl`), '');
  fs.writeFileSync(path.join(dir, 'notes.txt'), '');
  assert.strictEqual(h.purge(dir, Date.parse('2026-12-11T12:00:00Z')), 2);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['notes.txt', 'telemetry-2026-12-04.jsonl', 'telemetry-2026-12-11.jsonl']);
});
