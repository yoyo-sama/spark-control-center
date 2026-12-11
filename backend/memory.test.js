// node --test backend/memory.test.js
// Fake /proc with a GB10-like layout (~120 GiB unified memory, one CUDA process in a
// container) and a fake state dir for the page cache drop request.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { parseMeminfo, parseComputeApps, readMemory, readDropStatus, requestDrop } = require('./memory');

const GiB = 1024 ** 3;
const CID = 'a'.repeat(64);

function fakeProc() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-test-'));
  const w = (rel, txt) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), txt);
  };
  const kB = (gib) => Math.round(gib * 1024 * 1024);
  w('meminfo', [
    `MemTotal:       ${kB(120)} kB`,
    `MemFree:        ${kB(20)} kB`,
    `MemAvailable:   ${kB(70)} kB`,
    `Buffers:        ${kB(1)} kB`,
    `Cached:         ${kB(52)} kB`,
    `SwapCached:     0 kB`,
    `Shmem:          ${kB(2)} kB`,
    `SwapTotal:      ${kB(16)} kB`,
    `SwapFree:       ${kB(15)} kB`,
    'HugePages_Total:       0',
  ].join('\n'));
  w('4242/comm', 'llama-server\n');
  w('4242/cgroup', `0::/system.slice/docker-${CID}.scope\n`);
  w('4242/status', 'Name:\tllama-server\nVmRSS:\t  2097152 kB\n');
  w('77/status', 'Name:\tnode\nVmRSS:\t  524288 kB\n');
  w('2/status', 'Name:\tkthreadd\n'); // kernel thread: no VmRSS
  w('self/status', 'Name:\tx\nVmRSS:\t1 kB\n'); // not a pid directory
  return root;
}

test('parseMeminfo reads kB lines as bytes and plain counters as is', () => {
  const m = parseMeminfo('MemTotal:  10 kB\nHugePages_Total:   3\nActive(anon):  2 kB\ngarbage');
  assert.deepStrictEqual(m, { MemTotal: 10240, HugePages_Total: 3, 'Active(anon)': 2048 });
});

test('parseComputeApps keeps valid rows, MiB to bytes, commas inside names', () => {
  const apps = parseComputeApps('4242, /usr/bin/llama-server, 40960\n0, bad, 1\n12, x, [N/A]\n13, a,b, 1\n');
  assert.deepStrictEqual(apps, [
    { pid: 4242, name: '/usr/bin/llama-server', bytes: 40960 * 1024 * 1024 },
    { pid: 13, name: 'a,b', bytes: 1024 * 1024 },
  ]);
});

test('segments split MemTotal into CUDA processes, other use, reclaimable cache and free', () => {
  const info = readMemory({
    procRoot: fakeProc(),
    gpuApps: [{ pid: 4242, name: 'llama-server', bytes: 40 * GiB }],
    containerNames: new Map([[CID, 'llama']]),
  });
  assert.strictEqual(info.totalBytes, 120 * GiB);
  assert.strictEqual(info.usedBytes, 50 * GiB);
  assert.strictEqual(info.reclaimableBytes, 50 * GiB);
  assert.strictEqual(info.swapUsedBytes, 1 * GiB);
  assert.deepStrictEqual(info.gpuProcesses, [{ pid: 4242, name: 'llama-server', container: 'llama', gpuBytes: 40 * GiB }]);
  assert.deepStrictEqual(info.segments.map((s) => [s.kind, s.bytes / GiB]), [
    ['gpu', 40], ['other', 10], ['cache', 50], ['free', 20],
  ]);
  assert.strictEqual(info.segments.reduce((s, x) => s + x.bytes, 0), info.totalBytes);
  assert.deepStrictEqual(info.topProcesses.map((p) => p.name), ['llama-server', 'node']);
});

test('segments still add up when MemAvailable is below MemFree or nvidia-smi over-reports', () => {
  const root = fakeProc();
  fs.writeFileSync(path.join(root, 'meminfo'), 'MemTotal: 1000 kB\nMemFree: 600 kB\nMemAvailable: 550 kB\n');
  const info = readMemory({ procRoot: root, gpuApps: [{ pid: 9, name: 'x', bytes: 10 * GiB }] });
  assert.strictEqual(info.segments.reduce((s, x) => s + x.bytes, 0), 1000 * 1024);
  assert.strictEqual(info.segments.find((s) => s.kind === 'other').bytes, 0);
  assert.strictEqual(info.gpuProcesses[0].container, null);
});

test('no meminfo: null, never throws', () => {
  assert.strictEqual(readMemory({ procRoot: '/nonexistent' }), null);
});

test('drop request: written atomically, refused while pending, allowed again once stuck', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-test-'));
  assert.deepStrictEqual(readDropStatus(dir), { pending: false, stuck: false, last: null });
  const id = requestDrop(dir);
  assert.match(id, /^[a-z0-9-]{36}$/); // the host only accepts [a-z0-9-]{1,64}
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'drop-caches.request'), 'utf8')).id, id);
  assert.deepStrictEqual(fs.readdirSync(dir), ['drop-caches.request']); // no temp file left
  assert.throws(() => requestDrop(dir), { code: 'PENDING' });
  const later = Date.now() + 3 * 60 * 1000;
  assert.strictEqual(readDropStatus(dir, later).stuck, true);
  assert.notStrictEqual(requestDrop(dir, later), id);
});

test('drop result is read back field by field', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-test-'));
  fs.writeFileSync(path.join(dir, 'drop-caches.result'), JSON.stringify({
    id: 'x', at: '2026-12-11T21:00:00.000Z', status: 'ok', detail: 'sync', dryRun: false, freedBytes: 5, extra: 1,
  }));
  assert.deepStrictEqual(readDropStatus(dir).last, {
    id: 'x', at: '2026-12-11T21:00:00.000Z', status: 'ok', detail: 'sync', dryRun: false, freedBytes: 5,
  });
});
