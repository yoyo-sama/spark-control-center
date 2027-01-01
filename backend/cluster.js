// GB10 cluster view: this machine and its peer(s) side by side, the ConnectX link between
// them, their version / setting differences, and the models spread over both.
// The only actions are reboot and shutdown (Lionel, 2027-01-01), on either machine, applied
// by each host's own root unit (see reboot.js); everything else is read-only.
//   GET  /api/cluster/node        this machine's own status (what peer.js relays to the peer)
//   POST /api/cluster/node/power  { action, confirm } on this machine (relayed too)
//   GET  /api/cluster             own status + each peer's, fetched through ITS peer.js
//   POST /api/cluster/power       { address, action, confirm } on any listed machine
// Settings (.env): CLUSTER_PEERS=ip[:port],...  CLUSTER_TOKEN=<shared secret>
const express = require('express');
const fs = require('fs');
const path = require('path');
const Docker = require('dockerode');
const { memo, getHostMetrics, getGpuMetrics } = require('./metrics');
const { getOsInfo, readDgxRelease, getNetworkInfo } = require('./machine');
const { readConnectX } = require('./firmware');
const cpufreq = require('./cpufreq');
const health = require('./health');
const { FULL_SPEED_MBPS, readPorts, withRates } = require('./clusterlink');
const { readWorkloads } = require('./workloads');
const power = require('./reboot');

const router = express.Router();
const docker = new Docker({ socketPath: '/var/run/docker.sock' });

const DEFAULT_PORT = 8082;
const MAX_BODY = 256 * 1024;
const TIMEOUT_MS = 5000; // the Insights page waits for this too
const STATE_DIR = process.env.GB10_STATE_DIR || '/etc/gb10-tuning';
const ACTIONS = ['reboot', 'poweroff', 'cancel'];
const HOST_SYS = () => process.env.HOST_SYS || '/host/sys';

// "192.168.100.11, 192.168.101.12:9000" -> { peers: [{ host, port }], invalid: [...] }
function parsePeers(text) {
  const peers = [];
  const invalid = [];
  for (const item of (text || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = item.match(/^([A-Za-z0-9][A-Za-z0-9.-]{0,252})(?::(\d{1,5}))?$/);
    const port = m?.[2] ? Number(m[2]) : DEFAULT_PORT;
    if (m && port > 0 && port < 65536) peers.push({ host: m[1], port });
    else invalid.push(item);
  }
  return { peers, invalid };
}

// --- this machine ---

let lastPorts = null;
let lastPortsAt = 0;

function readLink(network) {
  const now = Date.now();
  const ports = readPorts(HOST_SYS(), new Map(network.interfaces.map((i) => [i.name, i.addresses])));
  const out = withRates(ports, lastPorts, (now - lastPortsAt) / 1000);
  lastPorts = ports;
  lastPortsAt = now;
  return out;
}

function gpuCap() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'state.json'), 'utf8'));
    return Number.isInteger(s.gpuClockLimitMhz) ? s.gpuClockLimitMhz : null;
  } catch {
    return null;
  }
}

async function dockerFacts() {
  try {
    const [info, containers] = await Promise.all([docker.info(), docker.listContainers()]);
    return {
      // os.hostname() would be the container's own id.
      hostname: info.Name || null,
      names: new Map(containers.map((c) => [c.Id, (c.Names[0] || '').replace(/^\//, '')])),
    };
  } catch {
    return { hostname: null, names: new Map() };
  }
}

async function _nodeStatus() {
  const [facts, gpus, healthInfo] = await Promise.all([dockerFacts(), getGpuMetrics(), health.collect().catch(() => null)]);
  const host = getHostMetrics();
  const network = getNetworkInfo(HOST_SYS(), process.env.HOST_PROC_NET || '/proc/1/net');
  const osInfo = getOsInfo();
  const dgx = readDgxRelease(process.env.DGX_RELEASE_FILE || '/etc/dgx-release').fields;
  const checks = healthInfo ? healthInfo.checks : [];
  const gpu = gpus[0] || {};
  return {
    hostname: facts.hostname,
    metrics: {
      cpuPercent: host.cpu_percent,
      memTotalBytes: host.memory_total_bytes,
      memUsedBytes: host.memory_used_bytes,
      gpuPercent: gpu.utilization_percent ?? null,
      gpuTempC: gpu.temperature_celsius ?? null,
      gpuPowerW: gpu.power_draw_watts ?? null,
      uptimeSeconds: host.uptime_seconds,
    },
    versions: {
      dgxOs: dgx.DGX_OTA_VERSION || dgx.DGX_SWBUILD_VERSION || null,
      kernel: osInfo.kernel,
      driver: healthInfo ? healthInfo.driver : null,
      connectxFirmware: [...new Set(readConnectX(HOST_SYS()).map((c) => c.firmware))].join(', ') || null,
    },
    caps: {
      gpuClockLimitMhz: gpuCap(),
      cpuBigCoreMaxMhz: cpufreq.summarize(cpufreq.readBigCores()).cpuBigCoreMaxMhz,
    },
    ports: readLink(network),
    workloads: readWorkloads(process.env.HOST_PROC || '/proc', facts.names),
    problems: checks.filter((c) => c.status === 'warning' || c.status === 'critical').map((c) => ({ label: c.label, status: c.status, value: c.value })),
  };
}
const slowStatus = memo(_nodeStatus, 4000);
// Power progress is two small files: always fresh, so that a click shows at once.
const nodeStatus = async () => ({ ...(await slowStatus()), power: power.powerSummary(STATE_DIR) });

// --- peers ---

const str = (v, n = 120) => (typeof v === 'string' ? v.slice(0, n) : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const arr = (v, n) => (Array.isArray(v) ? v.slice(0, n).filter((x) => x && typeof x === 'object') : []);
const obj = (v) => (v && typeof v === 'object' ? v : {});

// The peer is another machine: its answer is rebuilt field by field, never passed through.
function normalize(raw) {
  const r = obj(raw);
  const pick = (o, keys, f) => Object.fromEntries(keys.map((k) => [k, f(obj(o)[k])]));
  return {
    hostname: str(r.hostname),
    metrics: pick(r.metrics, ['cpuPercent', 'memTotalBytes', 'memUsedBytes', 'gpuPercent', 'gpuTempC', 'gpuPowerW', 'uptimeSeconds'], num),
    versions: pick(r.versions, ['dgxOs', 'kernel', 'driver', 'connectxFirmware'], (v) => str(v)),
    caps: pick(r.caps, ['gpuClockLimitMhz', 'cpuBigCoreMaxMhz'], num),
    ports: arr(r.ports, 16).map((p) => ({
      port: str(p.port, 40) || '?',
      up: p.up === true,
      interfaces: arr(p.interfaces, 8).map((i) => ({
        name: str(i.name, 40) || '?',
        rdmaDevice: str(i.rdmaDevice, 40),
        up: i.up === true,
        speedMbps: num(i.speedMbps),
        mtu: num(i.mtu),
        addresses: (Array.isArray(i.addresses) ? i.addresses : []).slice(0, 8).map((a) => str(a, 45)).filter(Boolean),
        rdmaActive: i.rdmaActive === true,
        rates: pick(i.rates, ['ethRx', 'ethTx', 'rdmaRx', 'rdmaTx'], num),
      })),
    })),
    workloads: arr(r.workloads, 50).map((w) => ({
      engine: str(w.engine, 40) || '?',
      model: str(w.model, 200),
      name: str(w.name, 200),
      nodes: num(w.nodes),
      rank: num(w.rank),
      role: ['head', 'worker', 'node'].includes(w.role) ? w.role : null,
      container: str(w.container),
    })),
    power: r.power && typeof r.power === 'object' && power.KINDS.includes(r.power.kind)
      ? { kind: r.power.kind, state: str(r.power.state, 20), detail: str(r.power.detail, 300), ageSeconds: num(r.power.ageSeconds) }
      : null,
    problems: arr(r.problems, 30).map((p) => ({ label: str(p.label) || '?', status: p.status === 'critical' ? 'critical' : 'warning', value: str(p.value) || '' })),
  };
}

async function readCapped(res) {
  const chunks = [];
  let size = 0;
  for await (const c of res.body) {
    size += c.length;
    if (size > MAX_BODY) throw new Error('Answer too large');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function explain(err) {
  const code = err.cause?.code || err.code;
  if (err.name === 'TimeoutError') return 'No answer: the machine is off, or the link is down';
  if (code === 'ECONNREFUSED') return 'The machine answers but its cluster relay is not running';
  if (['EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT'].includes(code)) return 'No route: the machine is off, or the link is down';
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return 'The connection was cut: the relay or the machine is restarting';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Unknown host name';
  return err instanceof SyntaxError ? 'Unreadable answer' : code || err.message;
}

const addressOf = ({ host, port }) => (port === DEFAULT_PORT ? host : `${host}:${port}`);

async function fetchPeer({ host, port }, token, timeoutMs = TIMEOUT_MS) {
  const address = addressOf({ host, port });
  const fail = (error) => ({ address, ok: false, error, status: null });
  try {
    const res = await fetch(`http://${host}:${port}/status`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401) return fail('Token refused: CLUSTER_TOKEN differs between the two machines');
    if (res.status === 502) return fail('Relay reached, but the app behind it does not answer (stopped, or older than this one)');
    if (!res.ok) return fail(`Unexpected answer (HTTP ${res.status})`);
    return { address, ok: true, error: null, status: normalize(await readCapped(res)) };
  } catch (err) {
    return fail(explain(err));
  }
}

// --- reboot / shutdown ---

// Returns { code, body } like an HTTP answer, for this machine.
function localPower(action, stateDir = STATE_DIR) {
  try {
    if (action === 'cancel') {
      const done = power.KINDS.map((k) => power.cancelPower(stateDir, k)).some(Boolean);
      return done ? { code: 200, body: { cancelled: true } } : { code: 409, body: { error: 'Nothing to cancel' } };
    }
    return { code: 202, body: { id: power.requestPower(stateDir, action) } };
  } catch (err) {
    if (err.code === 'PENDING') return { code: 409, body: { error: err.message } };
    return { code: 500, body: { error: `Cannot write in ${stateDir}: ${err.message}` } };
  }
}

async function peerPower({ host, port }, token, action, timeoutMs = TIMEOUT_MS) {
  try {
    const res = await fetch(`http://${host}:${port}/power/${action}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401) return { code: 502, body: { error: 'Token refused: CLUSTER_TOKEN differs between the two machines' } };
    if (res.status === 404 || res.status === 502) return { code: 502, body: { error: 'The app on that machine is stopped or too old for this button: update it' } };
    const answer = obj(await readCapped(res));
    return { code: res.status, body: res.ok ? { ok: true } : { error: str(answer.error, 300) || `HTTP ${res.status}` } };
  } catch (err) {
    return { code: 502, body: { error: explain(err) } };
  }
}

// { action, confirm } with confirm repeating the action: a stray POST does nothing.
function badAction(body) {
  const b = obj(body);
  if (!ACTIONS.includes(b.action)) return 'Unknown action';
  return b.confirm === b.action ? null : 'Missing confirmation';
}

// --- comparison ---

const check = (id, label, status, value, detail = null) => ({ id, label, status, value, detail });

const COMPARED = [
  ['dgxOs', 'DGX OS', (s) => s.versions.dgxOs, 'Update both machines to the same DGX OS release.'],
  ['kernel', 'Kernel', (s) => s.versions.kernel, 'Update both machines, then reboot the one behind.'],
  ['driver', 'NVIDIA driver', (s) => s.versions.driver, 'Update both machines to the same driver.'],
  ['connectx', 'ConnectX firmware', (s) => s.versions.connectxFirmware, 'It ships with DGX OS releases: update both machines.'],
  ['gpu-cap', 'GPU clock cap', (s) => (s.caps.gpuClockLimitMhz === null ? 'none' : `${s.caps.gpuClockLimitMhz} MHz`), 'A split model runs at the pace of the slower machine: use the same cap on both.'],
  ['cpu-cap', 'CPU clock cap', (s) => (s.caps.cpuBigCoreMaxMhz === null ? null : `${s.caps.cpuBigCoreMaxMhz} MHz`), 'Use the same cap on both machines.'],
];

const nameOf = (n) => n.status?.hostname || n.address;

function linkChecks(node) {
  const name = nameOf(node);
  const up = node.status.ports.filter((p) => p.up);
  if (!node.status.ports.length) return [check(`link-${name}`, `Link, ${name}`, 'unknown', 'no ConnectX port found')];
  if (!up.length) return [check(`link-${name}`, `Link, ${name}`, 'warning', 'no cable detected', 'No ConnectX port is up: check the QSFP cable, then reboot with the cable plugged in.')];
  return up.map((p) => {
    const problems = [];
    const down = p.interfaces.filter((i) => !i.up);
    const slow = p.interfaces.filter((i) => i.up && i.speedMbps !== null && i.speedMbps < FULL_SPEED_MBPS);
    const bare = p.interfaces.filter((i) => i.up && !i.addresses.length);
    if (down.length) problems.push(`${down.map((i) => i.name).join(', ')} is down.`);
    if (slow.length) problems.push(`${slow.map((i) => `${i.name} negotiated ${i.speedMbps / 1000} Gb/s`).join(', ')} instead of ${FULL_SPEED_MBPS / 1000}: check the cable.`);
    if (bare.length) problems.push(`${bare.map((i) => i.name).join(', ')} has no IPv4 address: each half of the port carries about half of the bandwidth, both need one.`);
    const speeds = p.interfaces.filter((i) => i.up).map((i) => i.speedMbps).filter((s) => s !== null);
    return check(`link-${name}-${p.port}`, `Link, ${name} ${p.port}`, problems.length ? 'warning' : 'ok',
      speeds.length ? `up, ${Math.min(...speeds) / 1000} Gb/s` : 'up', problems.join(' ') || null);
  });
}

// Pure. nodes: [{ address, ok, error, status }], this machine first.
function buildChecks(nodes) {
  const checks = [];
  for (const n of nodes.slice(1)) {
    checks.push(n.ok
      ? check(`peer-${n.address}`, `Peer ${nameOf(n)}`, 'ok', 'reachable')
      : check(`peer-${n.address}`, `Peer ${n.address}`, 'critical', 'unreachable', `${n.error}.`));
  }
  const live = nodes.filter((n) => n.ok);
  for (const n of live) checks.push(...linkChecks(n));
  if (live.length < 2) return checks;

  const values = (get) => live.map((n) => [nameOf(n), get(n.status)]);
  const compare = (id, label, get, hint) => {
    const vs = values(get);
    if (vs.some(([, v]) => v === null)) return check(id, label, 'unknown', 'N/A', 'Not reported by every machine.');
    return new Set(vs.map(([, v]) => v)).size === 1
      ? check(id, label, 'ok', vs[0][1])
      : check(id, label, 'warning', 'different', `${vs.map(([n, v]) => `${n}: ${v}`).join(', ')}. ${hint}`);
  };
  checks.push(compare('mtu', 'Link MTU', (s) => {
    const m = [...new Set(s.ports.flatMap((p) => p.interfaces).filter((i) => i.up && i.mtu).map((i) => i.mtu))];
    return m.length ? m.sort((a, b) => a - b).join(' / ') : null;
  }, 'Large packets are dropped or fragmented: set the same MTU on both ends.'));
  for (const c of COMPARED) checks.push(compare(...c));
  return checks;
}

// Pure. Workloads that involve more than one machine, one line per engine + model.
function spanning(nodes) {
  const groups = new Map();
  for (const n of nodes.filter((x) => x.ok)) {
    for (const w of n.status.workloads) {
      const engine = w.engine.replace(/ RPC$/, ''); // llama.cpp head and its rpc-server
      if (!(w.nodes > 1) && !w.role) continue;
      // Grouped by model path: only the head may carry the served name.
      // Workers without a model name (Ray, rpc-server) are listed under their engine.
      const key = `${engine}|${w.model || ''}`;
      if (!groups.has(key)) groups.set(key, { engine, model: w.model, nodes: null, members: [] });
      const g = groups.get(key);
      g.name = g.name || w.name || null;
      g.nodes = Math.max(g.nodes || 0, w.nodes || 0) || null;
      g.members.push({ host: nameOf(n), role: w.role, container: w.container });
    }
  }
  return [...groups.values()];
}

async function _collect() {
  const { peers, invalid } = parsePeers(process.env.CLUSTER_PEERS);
  const token = process.env.CLUSTER_TOKEN || '';
  const problems = [];
  if (invalid.length) problems.push(`CLUSTER_PEERS: unreadable address ${invalid.join(', ')}`);
  if (peers.length && !token) problems.push('CLUSTER_TOKEN is empty');
  const usable = token ? peers : [];
  const [self, ...others] = await Promise.all([nodeStatus(), ...usable.map((p) => fetchPeer(p, token))]);
  const nodes = [{ address: 'local', ok: true, error: null, status: self }, ...others];
  return {
    configured: usable.length > 0,
    linkDetected: self.ports.some((p) => p.up),
    problems,
    nodes,
    checks: usable.length ? buildChecks(nodes) : linkChecks(nodes[0]),
    spanning: spanning(nodes),
  };
}
const collect = memo(_collect, 4000); // for the Insights

const answer = (fn) => async (req, res) => {
  try {
    res.json(await fn());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.get('/node', answer(nodeStatus));
router.get('/', answer(_collect)); // the page must see its own click: slow readings have their own cache

router.post('/node/power', (req, res) => {
  const bad = badAction(req.body);
  if (bad) return res.status(400).json({ error: bad });
  const { code, body } = localPower(req.body.action);
  res.status(code).json(body);
});

router.post('/power', async (req, res) => {
  const bad = badAction(req.body);
  if (bad) return res.status(400).json({ error: bad });
  const { address, action } = req.body;
  let result;
  if (address === 'local') {
    result = localPower(action);
  } else {
    // Only a machine of the .env list, never an address of the caller's choosing.
    const peer = parsePeers(process.env.CLUSTER_PEERS).peers.find((p) => addressOf(p) === address);
    if (!peer) return res.status(404).json({ error: 'Unknown machine' });
    result = await peerPower(peer, process.env.CLUSTER_TOKEN || '', action);
  }
  res.status(result.code).json(result.body);
});

module.exports = { router, collect, parsePeers, normalize, fetchPeer, localPower, peerPower, buildChecks, spanning };
