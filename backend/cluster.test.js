// node --test backend/cluster.test.js
// Fake sysfs / procfs and real loopback HTTP between two relays; no Docker, no GPU.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { readPorts, withRates, portKey } = require('./clusterlink');
const { identify, readWorkloads } = require('./workloads');
const { configError, createRelay } = require('./peer');
const { parsePeers, normalize, fetchPeer, localPower, peerPower, buildChecks, spanning } = require('./cluster');

const TOKEN = 'a'.repeat(64);

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-test-'));
  for (const [rel, txt] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), txt);
  }
  return root;
}

function sysfs() {
  const files = {};
  [['rocep1s0f0', 'enp1s0f0np0', true], ['roceP2p1s0f0', 'enP2p1s0f0np0', true], ['rocep1s0f1', 'enp1s0f1np1', false]].forEach(([dev, name, up]) => {
    const ib = `class/infiniband/${dev}`;
    files[`${ib}/fw_ver`] = '28.45.4028\n';
    files[`${ib}/device/net/${name}/x`] = '';
    files[`${ib}/ports/1/state`] = up ? '4: ACTIVE\n' : '1: DOWN\n';
    files[`${ib}/ports/1/counters/port_rcv_data`] = '1000\n';
    files[`${ib}/ports/1/counters/port_xmit_data`] = '500\n';
    files[`class/net/${name}/operstate`] = up ? 'up\n' : 'down\n';
    files[`class/net/${name}/speed`] = up ? '200000\n' : '-1\n';
    files[`class/net/${name}/mtu`] = '9000\n';
    files[`class/net/${name}/statistics/rx_bytes`] = '100\n';
    files[`class/net/${name}/statistics/tx_bytes`] = '200\n';
  });
  return tree(files);
}

test('the two PCIe halves of a QSFP port are grouped', () => {
  assert.strictEqual(portKey('enp1s0f0np0'), portKey('enP2p1s0f0np0'));
  assert.notStrictEqual(portKey('enp1s0f0np0'), portKey('enp1s0f1np1'));
  const ports = readPorts(sysfs(), new Map([['enp1s0f0np0', ['192.168.100.10']]]));
  assert.deepStrictEqual(ports.map((p) => [p.port, p.up, p.interfaces.length]), [['p1s0f0', true, 2], ['p1s0f1', false, 1]]);
  const i = ports[0].interfaces.find((x) => x.name === 'enp1s0f0np0');
  assert.deepStrictEqual([i.speedMbps, i.mtu, i.rdmaActive, i.addresses], [200000, 9000, true, ['192.168.100.10']]);
  assert.strictEqual(ports[1].interfaces[0].speedMbps, null);
  assert.deepStrictEqual(readPorts('/nonexistent'), []);
});

test('rates: RDMA words are bytes x 4, first reading and reset counters give null', () => {
  const root = sysfs();
  const a = readPorts(root);
  assert.strictEqual(withRates(a, null, 0)[0].interfaces[0].rates.rdmaRx, null);
  const dir = 'class/infiniband/rocep1s0f0/ports/1/counters';
  fs.writeFileSync(path.join(root, dir, 'port_rcv_data'), '2000');
  fs.writeFileSync(path.join(root, dir, 'port_xmit_data'), '0');
  const r = withRates(readPorts(root), a, 2)[0].interfaces.find((x) => x.name === 'enp1s0f0np0');
  assert.deepStrictEqual(r.rates, { ethRx: 0, ethTx: 0, rdmaRx: 2000, rdmaTx: null });
  assert.ok(!('counters' in r));
});

test('distributed engines are recognised', () => {
  const id = (s) => identify(s.split(' '));
  assert.deepStrictEqual(id('/usr/bin/python3 /usr/local/bin/vllm serve Qwen/Q3 --tensor-parallel-size 2'),
    { engine: 'vLLM', model: 'Qwen/Q3', nodes: 2, rank: null, role: 'head' });
  assert.strictEqual(id('python3 /bin/vllm serve Qwen/Q3 --nnodes 2 --node-rank 1 --headless').role, 'worker');
  assert.strictEqual(id('vllm serve Qwen/Q3').role, null);
  assert.strictEqual(id('python -m vllm.entrypoints.openai.api_server --model=/models/abc/').model, 'abc');
  assert.strictEqual(id('python3 -m sglang.launch_server --model-path a/b --nnodes 2 --node-rank 0').role, 'head');
  assert.strictEqual(id('python3 -m sglang.launch_server --model-path a/b --tp-size=1').role, null); // gb10-demo, 2026-12-31
  assert.strictEqual(id('python3 -m sglang.launch_server --model-path /model --served-model-name qwen4-35b-uncensored').name, 'qwen4-35b-uncensored');
  assert.strictEqual(id('/opt/llama-server -m /m/x.gguf --rpc 192.168.100.11:50052').nodes, 2);
  assert.strictEqual(id('/opt/rpc-server --host 0.0.0.0').role, 'worker');
  assert.strictEqual(id('/ray/core/raylet --node_ip=1.2.3.4').engine, 'Ray');
  assert.strictEqual(id('grep vllm'), null);
  assert.strictEqual(identify([]), null);
});

test('no secret of a command line gets out', () => {
  const root = tree({
    '10/cmdline': ['vllm', 'serve', 'Qwen/Q3', '--api-key', 'sk-SECRET', '--tensor-parallel-size', '2', '--hf-token=hf_SECRET'].join('\0'),
    '11/cmdline': ['vllm', 'serve', 'https://user:SECRET@host/x'].join('\0'),
    '10/cgroup': `0::/system.slice/docker-${'b'.repeat(64)}.scope`,
  });
  const w = readWorkloads(root, new Map([['b'.repeat(64), 'vllm-head']]));
  assert.ok(!JSON.stringify(w).includes('SECRET'));
  assert.strictEqual(w.find((x) => x.model === 'Qwen/Q3').container, 'vllm-head');
});

test('relay refuses an unsafe configuration', () => {
  assert.strictEqual(configError({ bind: '192.168.100.10', token: TOKEN }), null);
  for (const bad of [{ bind: '0.0.0.0', token: TOKEN }, { bind: '::', token: TOKEN }, { bind: '', token: TOKEN }, { bind: '192.168.100.10', token: 'short' }]) {
    assert.ok(configError(bad));
  }
});

test('peers list', () => {
  assert.deepStrictEqual(parsePeers('192.168.100.11, spark-2:9000'), { peers: [{ host: '192.168.100.11', port: 8082 }, { host: 'spark-2', port: 9000 }], invalid: [] });
  assert.deepStrictEqual(parsePeers('http://x/y, a:99999').invalid, ['http://x/y', 'a:99999']);
  assert.deepStrictEqual(parsePeers(undefined), { peers: [], invalid: [] });
});

const listen = (server) => new Promise((r) => { server.listen(0, '127.0.0.1', () => r(server.address().port)); });

test('relay: token, single route, upstream failure', async (t) => {
  const hits = [];
  const app = http.createServer((req, res) => { hits.push(req.url); res.end(JSON.stringify({ hostname: 'gb10-demo', evil: 1 })); });
  const appPort = await listen(app);
  const relay = createRelay({ token: TOKEN, upstream: `http://127.0.0.1:${appPort}/api/cluster/node` });
  const port = await listen(relay);
  t.after(() => { relay.close(); app.close(); relay.closeAllConnections(); app.closeAllConnections(); });

  const ok = await fetchPeer({ host: '127.0.0.1', port }, TOKEN);
  assert.deepStrictEqual([ok.ok, ok.status.hostname, 'evil' in ok.status], [true, 'gb10-demo', false]);
  assert.match((await fetchPeer({ host: '127.0.0.1', port }, 'wrong')).error, /Token refused/);

  const get = (p, method = 'GET', auth = `Bearer ${TOKEN}`) => fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Authorization: auth } }).then((r) => r.status);
  assert.strictEqual(await get('/api/containers'), 404);
  assert.strictEqual(await get('/status?x=../containers'), 404);
  assert.strictEqual(await get('/status', 'POST'), 404);
  assert.strictEqual(await get('/status', 'GET', ''), 401);
  assert.deepStrictEqual(hits, ['/api/cluster/node']); // nothing refused ever reached the app

  app.close();
  app.closeAllConnections();
  assert.match((await fetchPeer({ host: '127.0.0.1', port }, TOKEN)).error, /app behind it/);
  relay.close();
  relay.closeAllConnections();
  assert.match((await fetchPeer({ host: '127.0.0.1', port }, TOKEN)).error, /relay is not running|connection was cut/);
});

test('power: only the three actions go through the relay, with the token', async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-power-'));
  const hits = [];
  const app = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      hits.push(`${req.method} ${req.url} ${raw}`);
      const r = localPower(JSON.parse(raw).action, state);
      res.writeHead(r.code);
      res.end(JSON.stringify(r.body));
    });
  });
  const relay = createRelay({ token: TOKEN, upstream: `http://127.0.0.1:${await listen(app)}/api/cluster/node` });
  const port = await listen(relay);
  t.after(() => { relay.close(); app.close(); relay.closeAllConnections(); app.closeAllConnections(); });
  const peer = { host: '127.0.0.1', port };

  assert.strictEqual((await peerPower(peer, 'wrong', 'poweroff')).code, 502);
  const raw = (p, method) => fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Authorization: `Bearer ${TOKEN}` } }).then((r) => r.status);
  assert.strictEqual(await raw('/power/halt', 'POST'), 404);
  assert.strictEqual(await raw('/power/poweroff', 'GET'), 404);
  assert.deepStrictEqual(hits, []);

  assert.strictEqual((await peerPower(peer, TOKEN, 'poweroff')).code, 202);
  assert.ok(fs.existsSync(path.join(state, 'poweroff.request')));
  const again = await peerPower(peer, TOKEN, 'reboot');
  assert.deepStrictEqual([again.code, again.body.error], [409, 'A shutdown is already in progress']);
  assert.strictEqual((await peerPower(peer, TOKEN, 'cancel')).code, 200);
  assert.ok(!fs.existsSync(path.join(state, 'poweroff.request')));
  assert.match(hits[0], /^POST \/api\/cluster\/node\/power /);
});

test('a hostile or empty peer answer still has the full shape', () => {
  for (const raw of [null, 'x', { ports: 'x', workloads: [null, 3], metrics: { cpuPercent: 'NaN' }, hostname: { a: 1 } }]) {
    const n = normalize(raw);
    assert.strictEqual(n.hostname, null);
    assert.strictEqual(n.metrics.cpuPercent, null);
    assert.deepStrictEqual([n.ports, n.workloads, n.problems], [[], [], []]);
  }
});

function node(hostname, over = {}) {
  const iface = (name, extra) => ({ name, up: true, speedMbps: 200000, mtu: 9000, addresses: ['192.168.100.1'], ...extra });
  return {
    address: hostname, ok: true, error: null,
    status: normalize({
      hostname,
      versions: { dgxOs: '7.4', kernel: '6.17', driver: '580.95', connectxFirmware: '28.45', ...over.versions },
      caps: { gpuClockLimitMhz: 2100, cpuBigCoreMaxMhz: 3900, ...over.caps },
      ports: over.ports || [{ port: 'p1s0f0', up: true, interfaces: [iface('enp1s0f0np0'), iface('enP2p1s0f0np0', over.half)] }],
      workloads: over.workloads,
    }),
  };
}
const flagged = (nodes) => buildChecks(nodes).filter((c) => c.status !== 'ok').map((c) => c.id);

test('identical, well-cabled machines raise nothing', () => {
  assert.deepStrictEqual(flagged([node('a'), node('b')]), []);
});

test('differences and link problems are reported', () => {
  assert.deepStrictEqual(flagged([node('a'), node('b', { versions: { driver: '590.1' }, caps: { gpuClockLimitMhz: null } })]), ['driver', 'gpu-cap']);
  assert.deepStrictEqual(flagged([node('a'), node('b', { half: { addresses: [] } })]), ['link-b-p1s0f0']);
  assert.deepStrictEqual(flagged([node('a'), node('b', { half: { mtu: 1500 } })]), ['mtu']);
  assert.deepStrictEqual(flagged([node('a'), node('b', { half: { speedMbps: 100000 } })]), ['link-b-p1s0f0']);
  assert.deepStrictEqual(flagged([node('a'), node('b', { ports: [{ port: 'p', up: false, interfaces: [] }] })]), ['link-b', 'mtu']);
});

test('unreachable peer is critical and compares nothing', () => {
  const checks = buildChecks([node('a'), { address: '192.168.100.11', ok: false, error: 'No answer', status: null }]);
  assert.strictEqual(checks[0].status, 'critical');
  assert.ok(!checks.some((c) => c.id === 'driver'));
});

test('a model split over both machines is one line with both members', () => {
  const w = (role) => [{ engine: 'vLLM', model: 'Qwen/Q3', nodes: 2, role, container: 'vllm' }];
  const s = spanning([node('a', { workloads: w('head') }), node('b', { workloads: [...w('worker'), { engine: 'vLLM', model: 'solo', nodes: 1 }] })]);
  assert.strictEqual(s.length, 1);
  const named = (name) => [{ engine: 'SGLang', model: 'model', name, nodes: 2, role: name ? 'head' : 'worker' }];
  const t = spanning([node('a', { workloads: named('qwen') }), node('b', { workloads: named(null) })]);
  assert.deepStrictEqual([t.length, t[0].name, t[0].members.length], [1, 'qwen', 2]);
  assert.deepStrictEqual(s[0].members.map((m) => `${m.host}:${m.role}`), ['a:head', 'b:worker']);
});
