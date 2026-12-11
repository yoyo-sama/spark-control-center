// node --test backend/firmware.test.js
// Fake /sys/class/infiniband with the four mlx5 ports of a GB10's ConnectX-7, plus a fake
// dgx-health snapshot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { readFirmware, readConnectX } = require('./firmware');

function fakeSys() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-test-'));
  const w = (rel, txt) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), `${txt}\n`);
  };
  ['mlx5_0', 'mlx5_1', 'mlx5_2', 'mlx5_3'].forEach((d, i) => {
    w(`class/infiniband/${d}/fw_ver`, '28.45.1020');
    w(`class/infiniband/${d}/hca_type`, 'MT4129');
    w(`class/infiniband/${d}/board_id`, 'NVD0000000087');
    if (i < 2) fs.mkdirSync(path.join(root, `class/infiniband/${d}/device/net/enp1s0f${i}np${i}`), { recursive: true });
  });
  w('class/infiniband/rxe0/node_type', '1'); // soft-RoCE: no fw_ver, skipped
  return root;
}

test('ConnectX ports with the same board and firmware are one card', () => {
  const cards = readConnectX(fakeSys());
  assert.deepStrictEqual(cards, [{
    model: 'ConnectX-7',
    hcaType: 'MT4129',
    boardId: 'NVD0000000087',
    firmware: '28.45.1020',
    devices: ['mlx5_0', 'mlx5_1', 'mlx5_2', 'mlx5_3'],
    interfaces: ['enp1s0f0np0', 'enp1s0f1np1'],
  }]);
  assert.deepStrictEqual(readConnectX('/nonexistent'), []);
});

test('fwupd devices and packages come from the snapshot, pending updates counted', () => {
  const r = readFirmware({
    sysRoot: '/nonexistent',
    snapshot: {
      generatedAt: '2026-12-11T22:00:00Z',
      firmware: [
        { name: 'System Firmware', vendor: 'Dell Inc.', version: '5.36.0', plugin: 'uefi_capsule', update: { version: '5.40.0', summary: 's', urgency: 'high' } },
        { name: 'Micron 2500', vendor: 'Micron', version: '25000102', plugin: 'nvme', update: null },
        'garbage',
      ],
      packages: [{ name: 'nvidia-driver-580-open', version: '580.95.05-0ubuntu1' }, { name: 'x' }],
    },
  });
  assert.strictEqual(r.fwupd.length, 2);
  assert.strictEqual(r.pendingFirmware, 1);
  assert.deepStrictEqual(r.fwupd[0].update, { version: '5.40.0', summary: 's', urgency: 'high' });
  assert.deepStrictEqual(r.packages, [{ name: 'nvidia-driver-580-open', version: '580.95.05-0ubuntu1' }]);
  assert.strictEqual(r.snapshotInstalled, true);
});

test('no snapshot or an old one without firmware: nulls, ConnectX still read', () => {
  const none = readFirmware({ sysRoot: fakeSys(), snapshot: null });
  assert.strictEqual(none.fwupd, null);
  assert.strictEqual(none.packages, null);
  assert.strictEqual(none.snapshotInstalled, false);
  assert.strictEqual(none.connectx.length, 1);
  const old = readFirmware({ sysRoot: '/nonexistent', snapshot: { generatedAt: 'x', xid: null } });
  assert.strictEqual(old.fwupd, null);
  assert.strictEqual(old.snapshotInstalled, true);
});
