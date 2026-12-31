// node --test backend/health.test.js
// buildChecks is pure: synthetic facts in, checks out. No nvidia-smi, Docker or host files.
const test = require('node:test');
const assert = require('node:assert');
const { buildChecks } = require('./health');

const NOW = Date.parse('2026-12-11T22:00:00Z');
const SNAP = {
  generatedAt: '2026-12-11T21:50:00Z',
  xid: { count: 0, codes: {}, recent: [] },
  dkms: [{ module: 'nvidia', version: '580.95.05', kernel: '6.17.0-1008-nvidia', status: 'installed' }],
  reboot: { required: false, packages: [] },
  failedUnits: [],
  dpkgAudit: [],
  containerToolkit: '1.17.8',
  cudaToolkit: '13.0.2',
};
const BASE = {
  kernel: '6.17.0-1008-nvidia',
  osPretty: 'Ubuntu 24.04.3 LTS',
  dgx: { DGX_PRETTY_NAME: 'NVIDIA DGX Spark', DGX_SWBUILD_VERSION: '7.2.3', DGX_OTA_VERSION: '2610' },
  smi: { ok: true, driver: '580.95.05', cuda: '13.0' },
  moduleVersion: '580.95.05',
  runtimes: { names: ['io.containerd.runc.v2', 'nvidia', 'runc'], cdi: false },
  snapshot: SNAP,
  now: NOW,
};
const byId = (r, id) => r.checks.find((c) => c.id === id);

test('a healthy machine is all ok, with versions as values', () => {
  const r = buildChecks(BASE);
  assert.deepStrictEqual(r.checks.filter((c) => c.status !== 'ok').map((c) => c.id), []);
  assert.strictEqual(byId(r, 'os').value, 'NVIDIA DGX Spark · 7.2.3 · Ubuntu 24.04.3 LTS');
  assert.strictEqual(byId(r, 'cuda').value, 'driver API 13.0 · toolkit 13.0.2');
  assert.strictEqual(byId(r, 'container-runtime').value, 'nvidia runtime · toolkit 1.17.8');
  assert.deepStrictEqual(r.snapshot, { installed: true, generatedAt: '2026-12-11T21:50:00.000Z', stale: false });
});

test('nvidia-smi failure is critical and shows its message', () => {
  const r = buildChecks({ ...BASE, smi: { ok: false, error: 'Failed to initialize NVML: Driver/library version mismatch' } });
  const c = byId(r, 'driver');
  assert.strictEqual(c.status, 'critical');
  assert.match(c.detail, /version mismatch/);
});

test('loaded module older than the driver packages asks for a reboot', () => {
  const c = byId(buildChecks({ ...BASE, moduleVersion: '580.82.07' }), 'driver');
  assert.strictEqual(c.status, 'warning');
  assert.match(c.detail, /reboot/);
});

test('GPU access through CDI, or seen from this container, needs no nvidia runtime', () => {
  const get = (o) => byId(buildChecks({ ...BASE, ...o }), 'container-runtime');
  assert.deepStrictEqual([get({ runtimes: { names: ['runc'], cdi: true } }).status, get({ runtimes: { names: ['runc'], cdi: true } }).value], ['ok', 'CDI · toolkit 1.17.8']);
  assert.strictEqual(get({ runtimes: { names: ['runc'], cdi: false }, gpuInContainer: true }).status, 'ok');
});

test('no GPU access for containers is a warning with the fix', () => {
  const c = byId(buildChecks({ ...BASE, runtimes: { names: ['runc'], cdi: false } }), 'container-runtime');
  assert.strictEqual(c.status, 'warning');
  assert.match(c.detail, /nvidia-ctk runtime configure/);
});

test('Xid: application codes warn, hardware codes are critical', () => {
  const app = byId(buildChecks({ ...BASE, snapshot: { ...SNAP, xid: { count: 2, codes: { 31: 2 }, recent: [{ time: 't', code: 31, detail: 'pid=1' }] } } }), 'xid');
  assert.strictEqual(app.status, 'warning');
  assert.strictEqual(app.value, '2 (Xid 31 × 2)');
  assert.match(app.detail, /Last: t, Xid 31 \(pid=1\)/);
  const hw = byId(buildChecks({ ...BASE, snapshot: { ...SNAP, xid: { count: 1, codes: { 79: 1 }, recent: [] } } }), 'xid');
  assert.strictEqual(hw.status, 'critical');
});

test('DKMS, reboot, failed units and dpkg warn with details', () => {
  const r = buildChecks({
    ...BASE,
    snapshot: {
      ...SNAP,
      dkms: [...SNAP.dkms, { module: 'nvidia-fs', version: '2.26', kernel: '6.17.0-1010-nvidia', status: 'built' }],
      reboot: { required: true, packages: ['linux-base'] },
      failedUnits: ['fwupd-refresh.service'],
      dpkgAudit: ['The following packages are only half configured'],
    },
  });
  assert.deepStrictEqual(r.checks.filter((c) => c.status === 'warning').map((c) => c.id), ['dkms', 'reboot', 'failed-units', 'dpkg']);
  assert.match(byId(r, 'dkms').detail, /nvidia-fs 2\.26 \(6\.17\.0-1010-nvidia\): built/);
  assert.strictEqual(byId(r, 'reboot').detail, 'Requested by linux-base.');
});

test('no snapshot: host checks are unknown with the install hint, local checks still run', () => {
  const r = buildChecks({ ...BASE, snapshot: null });
  assert.deepStrictEqual(r.snapshot, { installed: false, generatedAt: null, stale: false });
  for (const id of ['xid', 'dkms', 'reboot', 'failed-units', 'dpkg']) {
    assert.strictEqual(byId(r, id).status, 'unknown');
    assert.match(byId(r, id).detail, /dgx-health timer/);
  }
  assert.strictEqual(byId(r, 'driver').status, 'ok');
  assert.strictEqual(byId(r, 'cuda').value, 'driver API 13.0');
});

test('an old snapshot is stale', () => {
  assert.strictEqual(buildChecks({ ...BASE, snapshot: { ...SNAP, generatedAt: '2026-12-11T19:00:00Z' } }).snapshot.stale, true);
});
