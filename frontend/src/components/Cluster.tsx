import { useEffect, useState } from 'react';
import { Cable, GitCompareArrows, Loader2, Server, Share2 } from 'lucide-react';
import type { ClusterInfo, ClusterNode, ClusterStatus } from '../types';

const DOT = { ok: 'bg-emerald-500', warning: 'bg-amber-500', critical: 'bg-red-500', unknown: 'bg-zinc-400' };
const card = 'bg-surface border border-line rounded-xl p-4';
const heading = 'text-sm font-semibold tracking-tight inline-flex items-center gap-2 mb-3';

const pct = (v: number | null) => (v === null ? 'N/A' : `${Math.round(v)} %`);
const gib = (v: number | null) => (v === null ? 'N/A' : `${(v / 1024 ** 3).toFixed(0)} GiB`);

// Network speeds are quoted in bits, like the link itself (200 Gb/s).
function bits(bytesPerSecond: number | null): string {
  if (bytesPerSecond === null) return '…';
  const b = bytesPerSecond * 8;
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} Gb/s`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} Mb/s`;
  return `${(b / 1e3).toFixed(0)} kb/s`;
}

function uptime(s: number | null): string {
  if (s === null) return 'N/A';
  const h = Math.floor(s / 3600);
  return h >= 48 ? `${Math.floor(h / 24)} days` : `${h} h`;
}

function Meter({ label, percent, text }: { label: string; percent: number | null; text: string }) {
  return (
    <div>
      <div className="flex justify-between gap-3 text-sm">
        <span className="text-muted">{label}</span>
        <span className="font-medium tabular-nums">{text}</span>
      </div>
      <div className="mt-1 h-1 rounded-full bg-hover overflow-hidden">
        <div className="h-full rounded-full bg-sky-500" style={{ width: `${Math.min(Math.max(percent ?? 0, 0), 100)}%` }} />
      </div>
    </div>
  );
}

function workloadLabel(w: ClusterStatus['workloads'][number]): string {
  return [w.engine, w.name ?? w.model].filter(Boolean).join(' · ');
}

function NodeCard({ node, local }: { node: ClusterNode; local: boolean }) {
  const s = node.status;
  return (
    <div className={card}>
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold tracking-tight inline-flex items-center gap-2 min-w-0">
          <Server size={15} strokeWidth={2} className="shrink-0" />
          <span className="truncate">{s?.hostname ?? (local ? 'This machine' : node.address)}</span>
        </h2>
        <span className="text-xs text-muted inline-flex items-center gap-1.5 shrink-0">
          <span className={`w-2 h-2 rounded-full ${node.ok ? DOT.ok : DOT.critical}`} />
          {local ? 'this machine' : node.ok ? node.address : 'unreachable'}
        </span>
      </div>
      {!s ? (
        <p className="text-sm text-red-600 dark:text-red-400">{node.error}.</p>
      ) : (
        <>
          <div className="space-y-2.5">
            <Meter label="GPU" percent={s.metrics.gpuPercent} text={pct(s.metrics.gpuPercent)} />
            <Meter
              label="Unified memory"
              percent={s.metrics.memTotalBytes && s.metrics.memUsedBytes !== null ? (s.metrics.memUsedBytes / s.metrics.memTotalBytes) * 100 : null}
              text={`${gib(s.metrics.memUsedBytes)} of ${gib(s.metrics.memTotalBytes)}`}
            />
            <Meter label="CPU" percent={s.metrics.cpuPercent} text={pct(s.metrics.cpuPercent)} />
          </div>
          <p className="mt-3 text-xs text-muted tabular-nums">
            {s.metrics.gpuTempC !== null && `GPU ${s.metrics.gpuTempC} °C · `}
            {s.metrics.gpuPowerW !== null && `${s.metrics.gpuPowerW.toFixed(0)} W · `}up {uptime(s.metrics.uptimeSeconds)}
          </p>
          <div className="mt-3 pt-3 border-t border-line">
            <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1">Inference engines</p>
            {s.workloads.length === 0 ? (
              <p className="text-xs text-muted">None running.</p>
            ) : (
              s.workloads.map((w, i) => (
                <p key={i} className="text-sm break-words">
                  {workloadLabel(w)}
                  {w.container && <span className="text-xs text-muted"> in {w.container}</span>}
                </p>
              ))
            )}
          </div>
          {s.problems.length > 0 && (
            <div className="mt-3 pt-3 border-t border-line">
              <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1">Platform health</p>
              {s.problems.map((p) => (
                <p key={p.label} className={`text-xs ${p.status === 'critical' ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>
                  {p.label}: {p.value}
                </p>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function LinkCard({ nodes }: { nodes: ClusterNode[] }) {
  const rows = nodes.flatMap((n) =>
    (n.status?.ports ?? []).filter((p) => p.up).flatMap((p) => p.interfaces.map((i) => ({ host: n.status?.hostname ?? n.address, ...i }))),
  );
  return (
    <div className={`${card} mb-6`}>
      <h2 className={heading}>
        <Cable size={15} strokeWidth={2} />
        ConnectX link
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">No ConnectX port is up.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-muted text-left">
                {['Machine', 'Interface', 'Address', 'Speed', 'MTU', 'RDMA in / out', 'TCP/IP in / out'].map((h) => (
                  <th key={h} className="font-medium pb-1.5 pr-4 whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {rows.map((r) => (
                <tr key={`${r.host}-${r.name}`} className="border-t border-line [&>td]:py-1.5 [&>td]:pr-4 [&>td]:whitespace-nowrap">
                  <td>{r.host}</td>
                  <td className="font-mono text-xs">{r.name}</td>
                  <td className="font-mono text-xs">{r.addresses.join(', ') || <span className="text-amber-600 dark:text-amber-400">none</span>}</td>
                  <td>{!r.up ? 'down' : r.speedMbps === null ? 'N/A' : `${r.speedMbps / 1000} Gb/s`}</td>
                  <td>{r.mtu ?? 'N/A'}</td>
                  <td className="!whitespace-normal">{r.rdmaActive ? `${bits(r.rates.rdmaRx)} / ${bits(r.rates.rdmaTx)}` : 'inactive'}</td>
                  <td className="!whitespace-normal">{bits(r.rates.ethRx)} / {bits(r.rates.ethTx)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
        One cable shows up as two interfaces that share its 200 Gb/s: the two speeds do not add up. Speed is what the
        ports negotiated, not a measured throughput.
      </p>
    </div>
  );
}

function SpanningCard({ info }: { info: ClusterInfo }) {
  return (
    <div className={card}>
      <h2 className={heading}>
        <Share2 size={15} strokeWidth={2} />
        Models across machines
      </h2>
      {info.spanning.length === 0 ? (
        <p className="text-sm text-muted">No model is split across the machines right now.</p>
      ) : (
        info.spanning.map((g) => (
          <div key={`${g.engine}-${g.model}`} className="py-1.5">
            <p className="text-sm font-medium break-words">{g.name ?? g.model ?? g.engine}</p>
            <p className="text-xs text-muted">
              {g.model && `${g.engine}, `}
              {g.nodes !== null && `set up for ${g.nodes} machines, `}
              seen on {g.members.map((m) => (m.role && m.role !== 'node' ? `${m.host} (${m.role})` : m.host)).join(', ')}
            </p>
          </div>
        ))
      )}
      <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
        Recognises vLLM, SGLang, Ray, llama.cpp RPC and torchrun from the running processes.
      </p>
    </div>
  );
}

function ChecksCard({ info }: { info: ClusterInfo }) {
  return (
    <div className={card}>
      <h2 className={heading}>
        <GitCompareArrows size={15} strokeWidth={2} />
        Consistency
      </h2>
      {info.checks.map((c) => {
        const flagged = c.status === 'warning' || c.status === 'critical';
        return (
          <div key={c.id} className="py-1" title={!flagged && c.detail ? c.detail : undefined}>
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="text-muted inline-flex items-center gap-2 min-w-0">
                <span className={`w-2 h-2 rounded-full shrink-0 ${DOT[c.status]}`} />
                <span className="truncate">{c.label}</span>
              </span>
              <span className="font-medium tabular-nums text-right">{c.value}</span>
            </div>
            {flagged && c.detail && (
              <p className={`mt-0.5 ml-4 text-xs ${c.status === 'critical' ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>
                {c.detail}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

// Read-only view of the GB10 cluster: machines, link, differences, distributed models.
export default function Cluster() {
  const [info, setInfo] = useState<ClusterInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    // Chained, not setInterval: an unreachable peer takes seconds to time out.
    const load = async () => {
      try {
        const res = await fetch('/api/cluster');
        if (!res.ok) throw new Error('Failed to load the cluster status');
        const data = await res.json();
        if (stopped) return;
        setInfo(data);
        setError(null);
      } catch (err) {
        if (!stopped) setError(err instanceof Error ? err.message : 'Unknown error');
      }
      if (!stopped) timer = setTimeout(load, 5000);
    };
    load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  return (
    <div className="p-6 lg:p-8">
      {error && (
        <div className="mb-6 p-4 rounded-lg border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 text-sm">{error}</div>
      )}
      {!info && !error && <Loader2 size={18} className="animate-spin text-muted" />}
      {info && (
        <>
          {(!info.configured || info.problems.length > 0) && (
            <div className="mb-6 p-4 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400 text-sm">
              {info.problems.length > 0
                ? `${info.problems.join('. ')}. Fix the .env file, then restart the app (README, “Cluster”).`
                : 'A ConnectX cable is connected, but this app is not paired with the other machine yet. Set CLUSTER_BIND, CLUSTER_PEERS and CLUSTER_TOKEN on both machines (README, “Cluster”).'}
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
            {info.nodes.map((n, i) => (
              <NodeCard key={n.address} node={n} local={i === 0} />
            ))}
          </div>
          <LinkCard nodes={info.nodes} />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            <SpanningCard info={info} />
            <ChecksCard info={info} />
          </div>
        </>
      )}
    </div>
  );
}
