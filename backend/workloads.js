// Inference / training engines able to span two machines, found in the host's processes
// (the container runs with pid: host). Command lines routinely carry secrets (--api-key,
// tokens): only the engine, the model name and the numeric distribution flags are ever
// extracted. The command line itself never leaves this file.
const fs = require('fs');
const path = require('path');

function readArgs(procRoot, pid) {
  try {
    return fs.readFileSync(path.join(procRoot, pid, 'cmdline'), 'utf8').split('\0').filter(Boolean);
  } catch {
    return []; // the process can vanish mid-scan
  }
}

function containerIdOf(procRoot, pid) {
  try {
    const cg = fs.readFileSync(path.join(procRoot, pid, 'cgroup'), 'utf8');
    return (cg.match(/docker-([a-f0-9]{64})\.scope/) || cg.match(/docker\/([a-f0-9]{64})/))?.[1] || null;
  } catch {
    return null;
  }
}

// Value of the first of `names` present, as "--flag value" or "--flag=value".
function flag(args, ...names) {
  for (let i = 0; i < args.length; i++) {
    for (const n of names) {
      if (args[i] === n) return args[i + 1] ?? null;
      if (args[i].startsWith(`${n}=`)) return args[i].slice(n.length + 1);
    }
  }
  return null;
}

const count = (v) => (v !== null && /^\d{1,4}$/.test(v) ? Number(v) : null);

// A model is a Hugging Face id or a path; anything else is dropped rather than shown.
function modelName(v) {
  if (!v || v.startsWith('-') || !/^[\w./@:+-]{1,200}$/.test(v) || v.includes('://')) return null;
  return v.startsWith('/') ? v.replace(/\/+$/, '').split('/').pop() : v;
}

const base = (a) => (a || '').split('/').pop();

// The name clients call the model by: a containerised model often lives at a bare "/model".
const servedName = (args) => modelName(flag(args, '--served-model-name', '--alias'));

// Pure. args -> { engine, model, name?, nodes, rank, role } or null. A GB10 has one GPU, so a
// parallel size of 2 means two machines.
function identify(args) {
  const w = detect(args);
  const name = w && w.model !== null ? servedName(args) : null;
  return name && name !== w.model ? { ...w, name } : w;
}

function detect(args) {
  if (!args.length) return null;
  const head = args.slice(0, 4).map(base);
  const nodes = count(flag(args, '--nnodes', '--num-nodes', '--num_nodes'));
  const rank = count(flag(args, '--node-rank', '--node_rank'));

  if (head[0] === 'raylet') return { engine: 'Ray', model: null, nodes: null, rank: null, role: 'node' };
  if (head[0] === 'rpc-server' || head[0] === 'ggml-rpc-server') {
    return { engine: 'llama.cpp RPC', model: null, nodes: null, rank: null, role: 'worker' };
  }
  if (head[0] === 'llama-server' || head[0] === 'llama-cli') {
    const rpc = flag(args, '--rpc');
    return {
      engine: 'llama.cpp',
      model: modelName(flag(args, '-m', '--model', '-hf', '--hf-repo')),
      nodes: rpc ? rpc.split(',').filter(Boolean).length + 1 : 1,
      rank: null,
      role: rpc ? 'head' : null,
    };
  }
  const serve = head.indexOf('serve');
  if ((serve > 0 && head[serve - 1] === 'vllm') || args.includes('vllm.entrypoints.openai.api_server')) {
    const positional = serve > 0 ? args[serve + 1] : null;
    const tp = count(flag(args, '--tensor-parallel-size', '-tp')) || 1;
    const pp = count(flag(args, '--pipeline-parallel-size', '-pp')) || 1;
    const n = Math.max(nodes || 1, tp * pp);
    return { engine: 'vLLM', model: modelName(positional) || modelName(flag(args, '--model')), nodes: n, rank, role: n > 1 ? (rank ? 'worker' : 'head') : null };
  }
  if (args.includes('sglang.launch_server') || (serve > 0 && head[serve - 1] === 'sglang')) {
    const tp = count(flag(args, '--tp-size', '--tensor-parallel-size', '--tp')) || 1;
    const n = Math.max(nodes || 1, tp);
    return { engine: 'SGLang', model: modelName(flag(args, '--model-path', '--model')), nodes: n, rank, role: n > 1 ? (rank ? 'worker' : 'head') : null };
  }
  if (head.includes('torchrun') && nodes > 1) {
    return { engine: 'torchrun', model: null, nodes, rank, role: rank ? 'worker' : 'head' };
  }
  return null;
}

function readWorkloads(procRoot = '/proc', containerNames = new Map()) {
  let pids;
  try {
    pids = fs.readdirSync(procRoot).filter((n) => /^\d+$/.test(n));
  } catch {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const pid of pids) {
    const w = identify(readArgs(procRoot, pid));
    if (!w) continue;
    const id = containerIdOf(procRoot, pid);
    const item = { ...w, container: id ? containerNames.get(id) || id.slice(0, 12) : null };
    const key = JSON.stringify(item); // a launcher and its child share the same arguments
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

module.exports = { identify, readWorkloads };
