// Audit trail: every request that changes something (POST / PUT / PATCH / DELETE under
// /api, previews excluded) is appended to AUDIT_DIR/audit.jsonl once its response is sent:
// what was done, on what, with which outcome. Only allow-listed details are kept (GB10
// desired values, deploy repo without credentials, backup paths): never a request body
// as such, never a token or a file content.
// Rotation: past MAX_BYTES the file becomes audit.1.jsonl (one generation kept).
// Idea from MyDGX's persistent logs and audit trail (MIT), reimplemented.
const express = require('express');
const fs = require('fs');
const path = require('path');

const router = express.Router();
const AUDIT_DIR = () => process.env.AUDIT_DIR || '/data/audit';
const MAX_BYTES = 1024 * 1024;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// [method, path regex, action label, target from match]
const ACTIONS = [
  ['PUT', /^\/api\/gb10\/state$/, 'GB10 settings changed', () => 'GB10'],
  ['POST', /^\/api\/gb10\/reapply$/, 'GB10 settings re-applied', () => 'GB10'],
  ['POST', /^\/api\/gb10\/memory\/drop-caches$/, 'Page cache drop requested', () => 'GB10'],
  ['POST', /^\/api\/gb10\/reboot$/, 'Reboot requested', () => 'GB10'],
  ['POST', /^\/api\/gb10\/reboot\/cancel$/, 'Reboot cancelled', () => 'GB10'],
  ['POST', /^\/api\/cluster\/power$/, 'Cluster power action', () => null],
  ['POST', /^\/api\/cluster\/node\/power$/, 'Power action from the cluster peer', () => 'GB10'],
  ['POST', /^\/api\/containers\/([^/]+)\/start$/, 'Container started', (m) => m[1]],
  ['POST', /^\/api\/containers\/([^/]+)\/stop$/, 'Container stopped', (m) => m[1]],
  ['POST', /^\/api\/containers\/([^/]+)\/restart$/, 'Container restarted', (m) => m[1]],
  ['DELETE', /^\/api\/containers\/([^/]+)$/, 'Container deleted', (m) => m[1]],
  ['POST', /^\/api\/deploy\/github$/, 'GitHub deploy started', () => null],
  ['POST', /^\/api\/apps\/([^/]+)\/apply$/, 'App configuration edited', (m) => m[1]],
  ['POST', /^\/api\/ports\/([^/]+)\/apply$/, 'Published port changed', (m) => m[1]],
  ['POST', /^\/api\/skills\/apply$/, 'Skill changed', () => null],
];

function describe(method, p) {
  for (const [m, re, label, target] of ACTIONS) {
    const match = method === m && p.match(re);
    if (match) return { action: label, target: target(match) };
  }
  return { action: `${method} ${p}`, target: null };
}

// https://user:token@github.com/x/y -> https://github.com/x/y
function stripCredentials(url) {
  return typeof url === 'string' ? url.replace(/^(https?:\/\/)[^@/]+@/, '$1') : null;
}

function detailFor(method, p, body, responseBody) {
  const d = {};
  if (method === 'PUT' && p === '/api/gb10/state' && body && typeof body === 'object') {
    // Keys are already validated against BOUNDS by the handler when the status is 2xx.
    for (const [k, v] of Object.entries(body)) if (v === null || ['number', 'boolean'].includes(typeof v)) d[k] = v;
  }
  if (p === '/api/deploy/github' && body) {
    d.repo = stripCredentials(body.repo);
    if (typeof body.branch === 'string') d.branch = body.branch.slice(0, 100);
    if (typeof body.name === 'string') d.name = body.name.slice(0, 100);
  }
  if (p.startsWith('/api/cluster/') && body) {
    if (typeof body.action === 'string') d.action = body.action.slice(0, 20);
    if (typeof body.address === 'string') d.machine = body.address.slice(0, 100);
  }
  if (responseBody && typeof responseBody === 'object') {
    if (typeof responseBody.backup === 'string') d.backup = responseBody.backup;
    if (typeof responseBody.id === 'string' && (p.endsWith('/drop-caches') || p.endsWith('/reboot'))) d.requestId = responseBody.id;
  }
  return Object.keys(d).length ? d : null;
}

function write(dir, entry) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'audit.jsonl');
  try {
    if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, path.join(dir, 'audit.1.jsonl'));
  } catch {
    /* no file yet */
  }
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

// resolveName(id) -> Promise<string|null>, for container ids (looked up BEFORE a delete).
function middleware({ dir = AUDIT_DIR, resolveName = async () => null, now = () => Date.now() } = {}) {
  return async (req, res, next) => {
    const p = req.path; // mounted with app.use() at the root: the full path
    if (!MUTATING.has(req.method) || !p.startsWith('/api/') || p.endsWith('/preview')) return next();
    const started = now();
    const { action, target } = describe(req.method, p);
    let name = null;
    if (target && p.startsWith('/api/containers/')) {
      try {
        name = await resolveName(target);
      } catch {
        name = null;
      }
    }
    let responseBody = null;
    const json = res.json.bind(res);
    res.json = (b) => {
      responseBody = b;
      return json(b);
    };
    res.on('finish', () => {
      const ok = res.statusCode < 400;
      const entry = {
        t: started,
        action,
        target: name || target,
        method: req.method,
        path: p,
        status: res.statusCode,
        ok,
        ms: now() - started,
        detail: detailFor(req.method, p, req.body, responseBody),
        error: !ok && responseBody && typeof responseBody.error === 'string' ? responseBody.error.slice(0, 300) : null,
        // The app binds 127.0.0.1; behind Tailscale Serve the client is in X-Forwarded-For.
        client: (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || null,
      };
      try {
        write(typeof dir === 'function' ? dir() : dir, entry);
      } catch (err) {
        console.error(`[audit] cannot write: ${err.message}`);
      }
    });
    next();
  };
}

function readEntries(dir, limit = 200) {
  const out = [];
  for (const f of ['audit.jsonl', 'audit.1.jsonl']) {
    let text = '';
    try {
      text = fs.readFileSync(path.join(dir, f), 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n').filter(Boolean).reverse();
    for (const line of lines) {
      try {
        out.push(JSON.parse(line));
      } catch {
        /* cut line */
      }
      if (out.length >= limit) return out;
    }
  }
  return out;
}

router.get('/', (req, res) => {
  const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 200));
  res.json({ entries: readEntries(AUDIT_DIR(), limit) });
});

module.exports = { router, middleware, describe, detailFor, readEntries, stripCredentials };
