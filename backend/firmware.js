// Firmware and installed versions, read-only:
// - ConnectX (mlx5) NICs straight from /host/sys/class/infiniband: firmware version, HCA type,
//   board id (PSID), net interfaces. Ports of one card share the same board + firmware, so they
//   are grouped into one line.
// - fwupd devices / pending firmware updates and key package versions from the host's
//   dgx-health.timer snapshot (fwupdmgr and dpkg-query run as root on the host).
// Idea from MyDGX's System > Updates (firmware, ConnectX-7, installed versions), MIT, reimplemented.
const express = require('express');
const fs = require('fs');
const path = require('path');

const router = express.Router();
const HEALTH_FILE = () => process.env.DGX_HEALTH_JSON || '/var/lib/spark-control-center/health.json';

// Mellanox / NVIDIA HCA device ids -> marketing name (only the ones a DGX can carry).
const HCA_NAMES = { 4123: 'ConnectX-6', 4125: 'ConnectX-6 Dx', 4127: 'ConnectX-6 Lx', 4129: 'ConnectX-7', 4131: 'ConnectX-8' };

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

function list(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function readConnectX(sysRoot = process.env.HOST_SYS || '/host/sys') {
  const base = path.join(sysRoot, 'class/infiniband');
  const cards = new Map();
  for (const dev of list(base)) {
    const dir = path.join(base, dev);
    const fw = read(path.join(dir, 'fw_ver'));
    if (!fw) continue;
    const hca = read(path.join(dir, 'hca_type')); // "MT4129"
    const board = read(path.join(dir, 'board_id')); // PSID, e.g. "MT_0000000970"
    const key = `${board}|${fw}|${hca}`;
    if (!cards.has(key)) {
      const id = hca && hca.match(/(\d{4})$/)?.[1];
      cards.set(key, { model: (id && HCA_NAMES[id]) || hca || 'Mellanox HCA', hcaType: hca, boardId: board, firmware: fw, devices: [], interfaces: [] });
    }
    const card = cards.get(key);
    card.devices.push(dev);
    card.interfaces.push(...list(path.join(dir, 'device/net')));
  }
  return [...cards.values()];
}

function readSnapshot(file = HEALTH_FILE()) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    return d && typeof d === 'object' ? d : null;
  } catch {
    return null;
  }
}

const str = (v) => (typeof v === 'string' ? v : null);

function readFirmware({ snapshot = readSnapshot(), sysRoot } = {}) {
  const fw = snapshot && Array.isArray(snapshot.firmware) ? snapshot.firmware : null;
  const pk = snapshot && Array.isArray(snapshot.packages) ? snapshot.packages : null;
  const devices = fw
    ? fw.filter((d) => d && typeof d === 'object').map((d) => ({
        name: str(d.name),
        vendor: str(d.vendor),
        version: str(d.version),
        plugin: str(d.plugin),
        update: d.update && typeof d.update === 'object'
          ? { version: str(d.update.version), summary: str(d.update.summary), urgency: str(d.update.urgency) }
          : null,
      }))
    : null;
  return {
    connectx: readConnectX(sysRoot),
    // null = not collected (no timer, or fwupd / dpkg-query missing on the host).
    fwupd: devices,
    pendingFirmware: devices ? devices.filter((d) => d.update).length : 0,
    packages: pk ? pk.filter((p) => p && str(p.name) && str(p.version)).map((p) => ({ name: p.name, version: p.version })) : null,
    snapshotInstalled: snapshot !== null,
    generatedAt: snapshot ? str(snapshot.generatedAt) : null,
  };
}

router.get('/', (req, res) => {
  res.json(readFirmware());
});

module.exports = { router, readFirmware, readConnectX };
