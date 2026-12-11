// node --test backend/storage.test.js
// Builds a fake /sys/block + mountinfo with the layout seen on a Dell Pro Max with GB10
// (one Micron 2500 NVMe, EFI + ext4 root) and checks the read-only storage view.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { readStorage, parseMountinfo, pcieLink, assessHealth } = require('./storage');

function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${content}\n`);
}

const HOST_MOUNTINFO = [
  '37 2 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw,errors=remount-ro',
  '115 37 259:1 / /boot/efi rw,relatime shared:91 - vfat /dev/nvme0n1p1 rw',
  '200 37 259:2 /home/spark /home/spark rw - ext4 /dev/nvme0n1p2 rw',
  '54 37 7:0 / /snap/bare/5 ro - squashfs /dev/loop0 ro',
].join('\n');

const SELF_MOUNTINFO = [
  '900 800 0:65 / / rw - overlay overlay rw',
  '901 900 259:2 /etc/gb10-tuning /etc/gb10-tuning rw - ext4 /dev/nvme0n1p2 rw',
].join('\n');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-test-'));
  const sys = path.join(root, 'sys');
  const d = 'block/nvme0n1';
  write(sys, `${d}/size`, 4000797360);
  write(sys, `${d}/removable`, 0);
  write(sys, `${d}/queue/rotational`, 0);
  write(sys, `${d}/device/model`, '2500 Micron 2048GB                      ');
  write(sys, `${d}/device/serial`, '25164F8B668D        ');
  write(sys, `${d}/device/firmware_rev`, '25000102');
  write(sys, `${d}/device/transport`, 'pcie');
  write(sys, `${d}/device/hwmon9/temp1_input`, 41850);
  write(sys, `${d}/device/device/current_link_speed`, '16.0 GT/s PCIe');
  write(sys, `${d}/device/device/current_link_width`, 4);
  write(sys, `${d}/device/device/max_link_speed`, '16.0 GT/s PCIe');
  write(sys, `${d}/device/device/max_link_width`, 4);
  // p10 must sort after p2 by partition number
  [['1', '259:1', 1048576], ['2', '259:2', 3999744000], ['10', '259:9', 2048]].forEach(([i, dev, size]) => {
    write(sys, `${d}/nvme0n1p${i}/partition`, i);
    write(sys, `${d}/nvme0n1p${i}/dev`, dev);
    write(sys, `${d}/nvme0n1p${i}/size`, size);
  });
  write(sys, 'block/loop0/size', 8); // never listed
  write(sys, 'block/sda/size', 0); // empty slot: skipped
  write(root, 'host-mountinfo', HOST_MOUNTINFO);
  write(root, 'self-mountinfo', SELF_MOUNTINFO);
  return {
    sysRoot: sys,
    hostMountinfo: path.join(root, 'host-mountinfo'),
    selfMountinfo: path.join(root, 'self-mountinfo'),
    smartFile: path.join(root, 'nvme-smart.json'), // absent unless a test writes it
    healthFile: path.join(root, 'health.json'), // idem
    root,
    statfs: (p) => {
      if (p !== '/etc/gb10-tuning') throw new Error('ENOENT');
      return { bsize: 4096, blocks: 491839228, bfree: 334376581, bavail: 309374085 };
    },
  };
}

test('describes the NVMe disk: model, technology, PCIe link, capacity, temperature', () => {
  const { disks } = readStorage(fixture());
  assert.strictEqual(disks.length, 1);
  const d = disks[0];
  assert.strictEqual(d.name, 'nvme0n1');
  assert.strictEqual(d.model, '2500 Micron 2048GB');
  assert.strictEqual(d.serial, '25164F8B668D');
  assert.strictEqual(d.firmware, '25000102');
  assert.strictEqual(d.technology, 'NVMe SSD');
  assert.strictEqual(d.interface, 'PCIe Gen4 x4');
  assert.strictEqual(d.sizeBytes, 4000797360 * 512);
  assert.strictEqual(d.tempC, 41.9);
  assert.strictEqual(d.removable, false);
});

test('maps partitions to host mount points and reads free space through a bind mount', () => {
  const d = readStorage(fixture()).disks[0];
  assert.deepStrictEqual(d.partitions.map((p) => p.name), ['nvme0n1p1', 'nvme0n1p2', 'nvme0n1p10']);
  const [efi, root, extra] = d.partitions;
  assert.strictEqual(efi.mountPoint, '/boot/efi');
  assert.strictEqual(efi.fsType, 'vfat');
  assert.strictEqual(efi.freeBytes, null); // no bind mount of that filesystem in the container
  assert.strictEqual(root.mountPoint, '/'); // shortest mount point, not /home/spark
  assert.strictEqual(root.fsType, 'ext4');
  assert.strictEqual(root.totalBytes, 491839228 * 4096);
  assert.strictEqual(root.usedBytes, (491839228 - 334376581) * 4096);
  assert.strictEqual(root.freeBytes, 309374085 * 4096);
  assert.strictEqual(extra.mountPoint, null);
  assert.strictEqual(d.freeBytes, 309374085 * 4096);
});

test('missing sources degrade to an empty list, never throw', () => {
  assert.deepStrictEqual(
    readStorage({
      sysRoot: '/nonexistent', hostMountinfo: '/nonexistent', selfMountinfo: '/nonexistent', healthFile: '/nonexistent',
    }),
    { disks: [], smart: { installed: false, tools: [] }, usage: null },
  );
});

test('parseMountinfo unescapes octal sequences in mount points', () => {
  const [m] = parseMountinfo('1 2 8:1 / /mnt/my\\040disk rw - ext4 /dev/sda1 rw');
  assert.deepStrictEqual(m, { dev: '8:1', mountPoint: '/mnt/my disk', fsType: 'ext4', source: '/dev/sda1' });
});

test('pcieLink names the generation from the link speed', () => {
  assert.strictEqual(pcieLink('16.0 GT/s PCIe', '4'), 'PCIe Gen4 x4');
  assert.strictEqual(pcieLink('8.0 GT/s PCIe', '2'), 'PCIe Gen3 x2');
  assert.strictEqual(pcieLink('32.0 GT/s PCIe', null), 'PCIe Gen5');
  assert.strictEqual(pcieLink(null, '4'), null);
});

// Snapshot as written by host/nvme-smart/nvme-smart.py (values made up).
const SMART = {
  criticalWarning: 0, availableSparePct: 100, spareThresholdPct: 5, percentUsed: 1, dataUnitsRead: 1000,
  dataUnitsWritten: 2000, powerCycles: 61, powerOnHours: 412, unsafeShutdowns: 9, mediaErrors: 0,
  errorLogEntries: 0, warningTempMinutes: 0, criticalTempMinutes: 0, temperatureC: 41,
};
const NOW = Date.parse('2026-12-11T22:00:00Z');

function withSmart(snapshot) {
  const f = fixture();
  fs.writeFileSync(f.smartFile, typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot));
  return readStorage({ ...f, now: NOW });
}

test('no SMART snapshot: health is null and the pipeline is reported as not installed', () => {
  const info = readStorage(fixture());
  assert.strictEqual(info.disks[0].health, null);
  assert.deepStrictEqual(info.smart, { installed: false, tools: [] });
});

test('attaches the controller SMART log to its namespace', () => {
  const info = withSmart({
    generatedAt: '2026-12-11T21:50:00Z', tools: ['nvme'],
    devices: [{ name: 'nvme0', source: 'nvme-cli', smart: SMART }],
  });
  const h = info.disks[0].health;
  assert.deepStrictEqual(info.smart, { installed: true, tools: ['nvme'] });
  assert.strictEqual(h.status, 'ok');
  assert.deepStrictEqual(h.reasons, []);
  assert.strictEqual(h.powerOnHours, 412);
  assert.strictEqual(h.unsafeShutdowns, 9);
  assert.strictEqual(h.bytesWritten, 2000 * 512000);
  assert.strictEqual(h.source, 'nvme-cli');
  assert.strictEqual(h.stale, false);
});

test('an old snapshot is stale, a broken one is ignored, a missing controller gives null', () => {
  const old = withSmart({ generatedAt: '2026-12-11T19:00:00Z', devices: [{ name: 'nvme0', smart: SMART }] });
  assert.strictEqual(old.disks[0].health.stale, true);
  const broken = withSmart('{not json');
  assert.strictEqual(broken.disks[0].health, null);
  assert.strictEqual(broken.smart.installed, false);
  const other = withSmart({ generatedAt: '2026-12-11T21:50:00Z', devices: [{ name: 'nvme1', smart: SMART }] });
  assert.strictEqual(other.disks[0].health, null);
  assert.strictEqual(other.smart.installed, true);
  const noTool = withSmart({ generatedAt: '2026-12-11T21:50:00Z', tools: [], devices: [{ name: 'nvme0', source: null, smart: null }] });
  assert.strictEqual(noTool.disks[0].health, null);
});

test('non-integer counters are dropped, not trusted', () => {
  const info = withSmart({
    generatedAt: '2026-12-11T21:50:00Z',
    devices: [{ name: 'nvme0', smart: { ...SMART, mediaErrors: '3', powerOnHours: -1 } }],
  });
  assert.strictEqual(info.disks[0].health.mediaErrors, null);
  assert.strictEqual(info.disks[0].health.powerOnHours, null);
});

test('assessHealth: critical warning and low spare are critical, wear and media errors warn', () => {
  const base = { ...SMART };
  assert.strictEqual(assessHealth(base).status, 'ok');
  assert.strictEqual(assessHealth({ ...base, criticalWarning: 4 }).status, 'critical');
  assert.strictEqual(assessHealth({ ...base, availableSparePct: 3 }).status, 'critical');
  assert.deepStrictEqual(assessHealth({ ...base, mediaErrors: 2 }), { status: 'warning', reasons: ['2 media errors'] });
  assert.strictEqual(assessHealth({ ...base, percentUsed: 80 }).status, 'warning');
  assert.strictEqual(assessHealth({ ...base, percentUsed: 79 }).status, 'ok');
});

test('disk usage breakdown: validated, largest first, "everything else" last, stale after 3 h', () => {
  const f = fixture();
  assert.strictEqual(readStorage(f).usage, null);
  fs.writeFileSync(f.healthFile, JSON.stringify({
    diskUsage: {
      measuredAt: '2026-12-11T21:00:00Z', measuredEpoch: 0, fsTotalBytes: 1000, fsUsedBytes: 900,
      items: [
        { category: 'docker', label: 'Docker', path: '/var/lib/docker', bytes: 100 },
        { category: 'system', label: 'System and everything else', path: '/', bytes: 400 },
        { category: 'models', label: '~spark/.ollama', path: '/home/spark/.ollama', bytes: 300 },
        { category: 'bogus', label: 'x', bytes: 1 },
        { category: 'home', label: '/home/spark (without models)', bytes: -5 },
      ],
    },
  }));
  const u = readStorage({ ...f, now: NOW }).usage;
  assert.deepStrictEqual(u.items.map((i) => [i.category, i.bytes]), [['models', 300], ['docker', 100], ['system', 400]]);
  assert.strictEqual(u.items[2].path, '/');
  assert.strictEqual(u.fsUsedBytes, 900);
  assert.strictEqual(u.stale, false);
  assert.strictEqual(readStorage({ ...f, now: NOW + 3 * 3600e3 }).usage.stale, true);
  fs.writeFileSync(f.healthFile, '{"diskUsage": null}');
  assert.strictEqual(readStorage(f).usage, null);
});
