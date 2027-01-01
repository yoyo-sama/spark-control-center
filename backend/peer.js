// Cluster relay: the only part of the app reachable from the other machine.
// The app itself has no authentication and holds docker.sock, so it stays on 127.0.0.1.
// This separate, unprivileged process listens on ONE address (the cluster link), and
// answers TWO requests carrying the shared token, each mapped to ONE fixed local URL:
//   GET /status            this machine's status
//   POST /power/<action>   reboot | poweroff | cancel (buttons of the Cluster page)
// Nothing else the caller sends is forwarded, so no other route can be reached through it.
const http = require('http');
const crypto = require('crypto');
const net = require('net');

const RETRY_MS = 10000;
const MIN_TOKEN = 32;
const POWER = new Map(['reboot', 'poweroff', 'cancel'].map((a) => [`/power/${a}`, a]));

function configError({ bind, token }) {
  if (!net.isIP(bind || '')) return 'CLUSTER_BIND must be the IP address of this machine on the cluster link';
  if (/^(0\.0\.0\.0|::|::0)$/.test(bind)) return 'CLUSTER_BIND must be one address, not every interface';
  if (!token || token.length < MIN_TOKEN) return `CLUSTER_TOKEN must be at least ${MIN_TOKEN} characters (openssl rand -hex 32)`;
  return null;
}

const digest = (s) => crypto.createHash('sha256').update(s).digest();

function createRelay({ token, upstream, timeoutMs = 4000 }) {
  const expected = digest(`Bearer ${token}`);
  return http.createServer(async (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (!crypto.timingSafeEqual(digest(req.headers.authorization || ''), expected)) return send(401, { error: 'Unauthorized' });
    const action = req.method === 'POST' ? POWER.get(req.url) : null;
    if (!action && !(req.method === 'GET' && req.url === '/status')) return send(404, { error: 'Not found' });
    try {
      const options = { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' };
      if (action) {
        const r = await fetch(`${upstream}/power`, {
          ...options,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, confirm: action }),
        });
        return send(r.status === 404 ? 502 : r.status, await r.text());
      }
      const r = await fetch(upstream, options);
      if (!r.ok) return send(502, { error: `Local app answered ${r.status}` });
      return send(200, await r.text());
    } catch {
      return send(502, { error: 'Local app unreachable' });
    }
  });
}

if (require.main === module) {
  const bind = process.env.CLUSTER_BIND;
  const token = process.env.CLUSTER_TOKEN;
  const port = Number(process.env.CLUSTER_PORT) || 8082;
  const upstream = process.env.CLUSTER_UPSTREAM || 'http://127.0.0.1:8081/api/cluster/node';
  const problem = configError({ bind, token });
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  const server = createRelay({ token, upstream });
  const listen = () => server.listen(port, bind, () => console.log(`Cluster relay on ${bind}:${port}`));
  // The address only exists while the cable is up: the other machine may be off at boot.
  server.on('error', (err) => {
    console.error(`${err.code}: retrying in ${RETRY_MS / 1000} s`);
    setTimeout(listen, RETRY_MS);
  });
  listen();
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
}

module.exports = { configError, createRelay, MIN_TOKEN };
