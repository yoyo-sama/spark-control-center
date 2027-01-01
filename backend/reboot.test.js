const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readRebootStatus, requestReboot, cancelReboot, requestPower, cancelPower, powerSummary } = require('./reboot');

const NOW = Date.parse('2026-12-11T22:00:00Z');
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'reboot-'));
const result = (d, r) => fs.writeFileSync(path.join(d, 'reboot.result'), JSON.stringify(r));

test('nothing requested yet', () => {
  assert.deepStrictEqual(readRebootStatus(dir(), NOW), { pending: false, stuck: false, waiting: false, last: null });
});

test('request writes a random id only, and refuses a second one while pending', () => {
  const d = dir();
  const id = requestReboot(d);
  const req = JSON.parse(fs.readFileSync(path.join(d, 'reboot.request'), 'utf8'));
  assert.strictEqual(req.id, id);
  assert.deepStrictEqual(Object.keys(req).sort(), ['id', 'requestedAt']);
  assert.throws(() => requestReboot(d), { code: 'PENDING' });
  // nobody picked it up for 2 min: a new request is allowed (it replaces the old one)
  assert.ok(readRebootStatus(d, Date.now() + 3 * 60e3).stuck);
  assert.notStrictEqual(requestReboot(d, Date.now() + 3 * 60e3), id);
});

test('host waiting: status parsed, no new request, cancel drops reboot.cancel', () => {
  const d = dir();
  result(d, {
    id: 'r-1', status: 'waiting', detail: 'attente', updatedAt: new Date(NOW - 5000).toISOString(), waitedS: 20,
    dryRun: false, gpu: { util: 90, tempC: 71, powerW: 'x' },
  });
  const s = readRebootStatus(d, NOW);
  assert.strictEqual(s.waiting, true);
  assert.deepStrictEqual(s.last.gpu, { util: 90, tempC: 71, powerW: null });
  assert.throws(() => requestReboot(d, NOW), { code: 'PENDING' });
  assert.strictEqual(cancelReboot(d, NOW), true);
  assert.ok(fs.existsSync(path.join(d, 'reboot.cancel')));
  // a "waiting" result the host stopped rewriting (crash, reboot done) is not waiting any more
  assert.strictEqual(readRebootStatus(d, NOW + 120e3).waiting, false);
});

test('cancel before the host took the request just removes it; nothing to cancel otherwise', () => {
  const d = dir();
  requestReboot(d);
  assert.strictEqual(cancelReboot(d), true);
  assert.ok(!fs.existsSync(path.join(d, 'reboot.request')));
  assert.ok(!fs.existsSync(path.join(d, 'reboot.cancel')));
  assert.strictEqual(cancelReboot(d), false);
  result(d, { status: 'nonsense' });
  assert.strictEqual(readRebootStatus(d).last, null);
});

test('shutdown has its own files, and excludes a reboot', () => {
  const d = dir();
  assert.strictEqual(powerSummary(d), null);
  requestPower(d, 'poweroff');
  assert.ok(fs.existsSync(path.join(d, 'poweroff.request')) && !fs.existsSync(path.join(d, 'reboot.request')));
  assert.throws(() => requestPower(d, 'reboot'), { code: 'PENDING' });
  assert.deepStrictEqual([powerSummary(d).kind, powerSummary(d).state], ['poweroff', 'pending']);
  assert.strictEqual(powerSummary(d, Date.now() + 3 * 60e3).state, 'stuck');
  assert.strictEqual(cancelPower(d, 'reboot'), false);
  assert.strictEqual(cancelPower(d, 'poweroff'), true);
  result(d, { status: 'skipped', detail: 'x', updatedAt: new Date(NOW - 30e3).toISOString() });
  assert.deepStrictEqual(powerSummary(d, NOW), { kind: 'reboot', state: 'skipped', detail: 'x', ageSeconds: 30 });
});
