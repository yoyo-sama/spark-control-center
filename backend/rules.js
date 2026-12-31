// The whole rule catalogue. Plain objects with a detect(facts) predicate —
// no rule language, no interpreter. A rule only exists here if it flags a REAL
// problem on this machine; settings that are already correct (CUDA_CACHE_MAXSIZE,
// NCCL_P2P_DISABLE) get no rule, so the page counts problems, not catalogue size.
// Oxford-less list: "a", "a and b", "a, b and c".
function nameList(names) {
  if (names.length <= 1) return names[0] || '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

module.exports = [
  {
    id: 'gpu-clock-cap-unset',
    severity: 'high',
    target: 'host',
    title: 'GPU clock cap not configured',
    why:
        'gpuClockLimitMhz is not set in /etc/gb10-tuning/state.json: the GPU clocks up freely, ' +
        'hits thermal throttling under long load, and generation times become erratic. ' +
        'Setting a cap stabilizes throughput. Configurable in the GB10 tab.',
    action: null,
    detect: (f) => !f.gpuClockCapSet,
  },
  {
    id: 'vm-swappiness-high',
    severity: 'medium',
    target: 'host',
    title: 'vm.swappiness is high',
    why:
        'On unified memory, the kernel and the GPU share the same RAM: a high swappiness pushes model ' +
        'pages out to disk and drags down generation performance. A value ≤ 10 is recommended ' +
        'on GB10. Configurable in the GB10 tab.',
    action: null,
    detect: (f) => f.vmSwappiness !== null && f.vmSwappiness > 10,
  },
  {
    id: 'comfy-attention-pytorch',
    severity: 'medium',
    target: 'comfyui',
    title: 'ComfyUI is using PyTorch attention',
    why:
        '--use-pytorch-cross-attention is active and --use-sage-attention is absent. SageAttention is significantly ' +
        'faster on Blackwell, but it cannot be enabled as is: scripts 20-SageAttention2.sh and ' +
        '21-SageAttention3-BlackwellOnly.sh are disabled (their nvcc command hardcodes -std=c++17 and fails to ' +
        'compile), so SageAttention is not installed in the image. These scripts must be unblocked first.',
    action: { kind: 'app', appId: 'comfyui' },
    detect: (f) =>
      f.comfyui &&
      f.comfyui.flags.includes('--use-pytorch-cross-attention') &&
      !f.comfyui.flags.includes('--use-sage-attention'),
  },
  {
    id: 'opencode-context-mismatch',
    severity: 'high',
    target: 'opencode',
    title: 'opencode advertises a context Ollama does not serve',
    why:
        'At least one model in opencode.json declares a limit.context different from OLLAMA_CONTEXT_LENGTH ' +
        'on the ollama-api container: opencode would advertise a context window it will not actually get, ' +
        'and long conversations would be silently truncated instead of triggering compaction in time. ' +
        'Align limit.context on every model with OLLAMA_CONTEXT_LENGTH. Configurable in the opencode tab.',
    action: { kind: 'app', appId: 'opencode' },
    detect: (f) =>
      !!f.opencode &&
      f.opencode.ollamaContextLength !== null &&
      f.opencode.declaredContexts.some((c) => c !== f.opencode.ollamaContextLength),
  },
  {
    id: 'opencode-model-drift',
    severity: 'medium',
    target: 'opencode',
    title: 'opencode and Ollama disagree on which models exist',
    why:
        'Either opencode.json declares a model Ollama does not serve (opencode would offer a model that fails ' +
        'at call time), or Ollama serves a model opencode does not expose (installed but unreachable from ' +
        'opencode). Configurable in the opencode tab.',
    action: { kind: 'app', appId: 'opencode' },
    detect: (f) =>
      !!f.opencode &&
      (f.opencode.declared.some((d) => !f.opencode.installed.includes(d)) ||
        f.opencode.installed.some((i) => !f.opencode.declared.includes(i))),
  },
  {
    id: 'system-updates-pending',
    // severity/why depend on the actual counts, unlike every rule above — resolved
    // against facts by insights.js (typeof === 'function' check), nothing fancier.
    severity: (f) => (f.updates.security > 0 ? 'high' : 'medium'),
    target: 'host',
    title: 'System updates pending',
    why: (f) =>
      `${f.updates.total} update(s) available, ${f.updates.security} of them security updates. ` +
      'Install via the DGX Dashboard or apt on the host — not from this console.',
    action: null,
    detect: (f) => !!f.updates && (f.updates.total > 0 || f.updates.security > 0),
  },
  {
    id: 'container-port-conflict',
    // A `no` restart policy usually means the container was stopped on purpose;
    // unless-stopped/always means it was meant to be up and is actually broken.
    severity: (f) => (f.portConflicts.some((c) => c.restartPolicy !== 'no') ? 'medium' : 'low'),
    target: 'host',
    title: 'Containers cannot start because a port is taken',
    // Grouped by (port, holder), and the victims split by intent: five containers blocked
    // by one port would otherwise read as five near-identical sentences nobody finishes.
    why: (f) =>
      [...f.portConflicts
        .reduce((acc, c) => {
          const key = `${c.port}|${c.heldBy}`;
          if (!acc.has(key)) acc.set(key, { port: c.port, heldBy: c.heldBy, wanted: [], parked: [] });
          acc.get(key)[c.restartPolicy === 'no' ? 'parked' : 'wanted'].push(c.name);
          return acc;
        }, new Map())
        .values()]
        .map(({ port, heldBy, wanted, parked }) => {
          const parts = [`Host port ${port} is held by ${heldBy}.`];
          if (wanted.length) parts.push(`${nameList(wanted)} ${wanted.length > 1 ? 'are' : 'is'} set to restart automatically and cannot start.`);
          if (parked.length) parts.push(`${nameList(parked)} ${parked.length > 1 ? 'are' : 'is'} stopped with restart policy "no", so possibly parked on purpose.`);
          return parts.join(' ');
        })
        .join(' '),
    action: null,
    detect: (f) => !!f.portConflicts && f.portConflicts.length > 0,
  },
  {
    id: 'nvme-health',
    // Fed by the host's nvme-smart.timer snapshot (storage.js assesses each drive).
    severity: (f) => (f.nvmeHealth.some((d) => d.status === 'critical') ? 'high' : 'medium'),
    target: 'host',
    title: 'NVMe drive health needs attention',
    why: (f) =>
      f.nvmeHealth.map((d) => `/dev/${d.name}${d.model ? ` (${d.model})` : ''}: ${d.reasons.join(', ')}.`).join(' ') +
      ' Back up what matters and check the drive with `sudo nvme smart-log` on the host. Details in the GB10 tab, Storage card.',
    action: null,
    detect: (f) => Array.isArray(f.nvmeHealth) && f.nvmeHealth.length > 0,
  },
  {
    id: 'platform-health',
    // Fed by health.js (nvidia-smi, loaded module, Docker runtimes + the dgx-health snapshot).
    severity: (f) => (f.platformHealth.some((c) => c.status === 'critical') ? 'high' : 'medium'),
    target: 'host',
    title: 'Platform health check failing',
    why: (f) =>
      f.platformHealth.map((c) => `${c.label}: ${c.value}${c.detail ? `. ${c.detail.replace(/\.?$/, '.')}` : '.'}`).join(' ') +
      ' Details in the GB10 tab, Platform health card.',
    action: null,
    detect: (f) => Array.isArray(f.platformHealth) && f.platformHealth.length > 0,
  },
  {
    id: 'firmware-update-pending',
    // fwupd devices with a newer release in the metadata cached on the host (dgx-health snapshot).
    severity: (f) => (f.firmwareUpdates.some((d) => /^(high|critical)$/i.test(d.update.urgency || '')) ? 'high' : 'low'),
    target: 'host',
    title: 'Firmware update available',
    why: (f) =>
      f.firmwareUpdates.map((d) => `${d.name}: ${d.version} → ${d.update.version}${d.update.urgency ? ` (${d.update.urgency})` : ''}.`).join(' ') +
      ' Install with sudo fwupdmgr update on the host, or from the DGX Dashboard; a reboot is usually needed.',
    action: null,
    detect: (f) => Array.isArray(f.firmwareUpdates) && f.firmwareUpdates.length > 0,
  },
  {
    id: 'cluster-health',
    // Fed by cluster.js: peer reachability, ConnectX link, version and setting differences.
    severity: (f) => (f.cluster.some((c) => c.status === 'critical') ? 'high' : 'medium'),
    target: 'host',
    title: 'Cluster needs attention',
    why: (f) =>
      f.cluster.map((c) => `${c.label}: ${c.value}${c.detail ? `. ${c.detail}` : '.'}`).join(' ') +
      ' Details in the Cluster page.',
    action: null,
    detect: (f) => Array.isArray(f.cluster) && f.cluster.length > 0,
  },
];
