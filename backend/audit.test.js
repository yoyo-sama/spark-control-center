// node --test backend/audit.test.js
// The middleware on a throwaway Express app with fake routes, files in a tmpdir.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const express = require('express');
const audit = require('./audit');

async function withApp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-test-'));
  let t = 1000;
  const app = express();
  app.use(express.json());
  app.use(audit.middleware({ dir, resolveName: async (id) => (id === 'abc' ? 'comfyui' : null), now: () => (t += 5) }));
  app.put('/api/gb10/state', (req, res) => res.json({ ok: true }));
  app.post('/api/containers/:id/stop', (req, res) => res.status(500).json({ error: 'boom' }));
  app.post('/api/apps/:id/preview', (req, res) => res.json({ token: 'secret' }));
  app.post('/api/apps/:id/apply', (req, res) => res.json({ ok: true, backup: '/x/config.yaml.bak-1' }));
  app.post('/api/deploy/github', (req, res) => res.json({ id: 'd1' }));
  app.get('/api/things', (req, res) => res.json({}));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) =>
    fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  try {
    await fn(call, dir);
  } finally {
    server.close();
  }
}

// The entry is written on 'finish', just after the client got its response.
const settle = () => new Promise((r) => setTimeout(r, 30));

test('records changes with allow-listed details, skips reads and previews', async () => {
  await withApp(async (call, dir) => {
    await call('PUT', '/api/gb10/state', { gpuClockLimitMhz: 2200, note: 'x' });
    await call('POST', '/api/containers/abc/stop');
    await call('POST', '/api/apps/comfyui/preview', { token: 'secret' });
    await call('POST', '/api/apps/comfyui/apply', { token: 'secret' });
    await call('POST', '/api/deploy/github', { repo: 'https://me:ghp_TOKEN@github.com/a/b', branch: 'main', env: { KEY: 'v' } });
    await call('GET', '/api/things');
    await settle();
    const entries = audit.readEntries(dir);
    assert.deepStrictEqual(entries.map((e) => e.action), [
      'GitHub deploy started', 'App configuration edited', 'Container stopped', 'GB10 settings changed',
    ]);
    const [deploy, apply, stop, state] = entries;
    assert.deepStrictEqual(state.detail, { gpuClockLimitMhz: 2200 });
    assert.strictEqual(state.ok, true);
    assert.strictEqual(stop.target, 'comfyui'); // name resolved from the id
    assert.strictEqual(stop.ok, false);
    assert.strictEqual(stop.error, 'boom');
    assert.deepStrictEqual(apply.detail, { backup: '/x/config.yaml.bak-1' });
    assert.deepStrictEqual(deploy.detail, { repo: 'https://github.com/a/b', branch: 'main' });
    const raw = fs.readFileSync(path.join(dir, 'audit.jsonl'), 'utf8');
    assert.ok(!raw.includes('secret') && !raw.includes('ghp_TOKEN') && !raw.includes('KEY'));
  });
});

test('rotation keeps one older file, read newest first across both', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-test-'));
  fs.writeFileSync(path.join(dir, 'audit.jsonl'), `${JSON.stringify({ t: 1, pad: 'x'.repeat(1024 * 1024 + 10) })}\n`);
  // next write rotates the oversized file
  const mw = audit.middleware({ dir });
  const req = { method: 'POST', path: '/api/gb10/reapply', headers: {}, socket: {}, body: {} };
  const handlers = {};
  const res = { statusCode: 200, json: () => {}, on: (ev, f) => { handlers[ev] = f; } };
  return mw(req, res, () => {}).then(() => {
    handlers.finish();
    assert.ok(fs.existsSync(path.join(dir, 'audit.1.jsonl')));
    const entries = audit.readEntries(dir, 10);
    assert.deepStrictEqual(entries.map((e) => e.t !== 1), [true, false]);
    assert.strictEqual(audit.readEntries(dir, 1).length, 1);
  });
});

test('describe falls back to method and path for routes not in the list', () => {
  assert.deepStrictEqual(audit.describe('POST', '/api/new/thing'), { action: 'POST /api/new/thing', target: null });
  assert.strictEqual(audit.stripCredentials('git@github.com:a/b.git'), 'git@github.com:a/b.git');
});
