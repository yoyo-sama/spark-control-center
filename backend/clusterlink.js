// The ConnectX side of a GB10 cluster, read-only from sysfs.
// One QSFP port of a GB10 shows up as TWO Ethernet interfaces (enp1s0f0np0 and
// enP2p1s0f0np0), each behind its own PCIe Gen5 x4 link, each with its own RoCE device.
// Both halves need an address for a cable to reach its full bandwidth, so they are
// grouped by physical port here.
// RDMA traffic bypasses the kernel network stack: it is absent from the netdev counters
// and only visible in the RoCE device's port counters, hence the two separate rates.
const fs = require('fs');
const path = require('path');

const FULL_SPEED_MBPS = 200000;

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null; // "speed" and "carrier" return EINVAL while the interface is down
  }
}

function list(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function int(file) {
  const v = read(file);
  return v !== null && /^-?\d+$/.test(v) ? Number(v) : null;
}

// enp1s0f0np0 / enP2p1s0f0np0 -> "p1s0f0": same key for the two PCIe halves of one port.
function portKey(iface) {
  return iface.match(/^en(?:P\d+)?(p\d+s\d+f\d+)(?:np\d+)?$/)?.[1] || iface;
}

// addresses: Map(iface -> [ipv4]). Returns [{ port, up, interfaces: [...] }].
function readPorts(sysRoot, addresses = new Map()) {
  const ib = path.join(sysRoot, 'class/infiniband');
  const ports = new Map();
  for (const dev of list(ib)) {
    if (!read(path.join(ib, dev, 'fw_ver'))) continue; // soft-RoCE
    for (const name of list(path.join(ib, dev, 'device/net'))) {
      const net = path.join(sysRoot, 'class/net', name);
      const counters = path.join(ib, dev, 'ports/1/counters');
      const speed = int(path.join(net, 'speed'));
      const words = (f) => {
        const v = int(path.join(counters, f));
        return v === null ? null : v * 4; // port_*_data count 32-bit words
      };
      const entry = {
        name,
        rdmaDevice: dev,
        up: read(path.join(net, 'operstate')) === 'up',
        speedMbps: speed !== null && speed > 0 ? speed : null,
        mtu: int(path.join(net, 'mtu')),
        addresses: addresses.get(name) || [],
        rdmaActive: /ACTIVE/.test(read(path.join(ib, dev, 'ports/1/state')) || ''),
        counters: {
          ethRx: int(path.join(net, 'statistics/rx_bytes')),
          ethTx: int(path.join(net, 'statistics/tx_bytes')),
          rdmaRx: words('port_rcv_data'),
          rdmaTx: words('port_xmit_data'),
        },
      };
      const key = portKey(name);
      if (!ports.has(key)) ports.set(key, { port: key, up: false, interfaces: [] });
      const p = ports.get(key);
      p.interfaces.push(entry);
      p.up = p.up || entry.up;
    }
  }
  return [...ports.values()];
}

// Turns the cumulative counters of two readings into bytes per second, in place of
// `counters`. A counter that went backwards (driver reload) gives null, not a spike.
function withRates(ports, previous, seconds) {
  const before = new Map((previous || []).flatMap((p) => p.interfaces.map((i) => [i.name, i.counters])));
  return ports.map((p) => ({
    ...p,
    interfaces: p.interfaces.map(({ counters, ...i }) => {
      const old = before.get(i.name);
      const rate = (k) =>
        old && seconds > 0 && counters[k] !== null && old[k] !== null && counters[k] >= old[k]
          ? (counters[k] - old[k]) / seconds
          : null;
      return { ...i, rates: { ethRx: rate('ethRx'), ethTx: rate('ethTx'), rdmaRx: rate('rdmaRx'), rdmaTx: rate('rdmaTx') } };
    }),
  }));
}

module.exports = { FULL_SPEED_MBPS, portKey, readPorts, withRates };
