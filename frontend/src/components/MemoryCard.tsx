import { useCallback, useEffect, useState } from 'react';
import { MemoryStick } from 'lucide-react';
import ConfirmModal from './ConfirmModal';
import type { MemoryInfo, MemorySegment } from '../types';

const API_BASE = '/api';

// Binary units, like free -h and nvidia-smi (memory is sold and reported in GiB).
function fmtGiB(bytes: number | null): string {
  if (bytes == null) return 'N/A';
  const gib = bytes / 1024 ** 3;
  if (gib >= 1) return `${gib.toFixed(gib >= 100 ? 0 : 1)} GiB`;
  return `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
}

function age(iso: string | null): string {
  if (!iso) return '';
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (min < 1) return 'just now';
  if (min < 120) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

const GPU_COLORS = ['bg-violet-500', 'bg-fuchsia-500', 'bg-indigo-500', 'bg-purple-400'];
const KIND_COLOR: Record<Exclude<MemorySegment['kind'], 'gpu'>, string> = {
  other: 'bg-zinc-500',
  cache: 'bg-sky-400',
  free: 'bg-emerald-500/40',
};

function segmentColor(seg: MemorySegment, gpuIndex: number): string {
  return seg.kind === 'gpu' ? GPU_COLORS[gpuIndex % GPU_COLORS.length] : KIND_COLOR[seg.kind];
}

// Unified memory of the GB10 (CPU and GPU share it), plus a page cache drop applied by the host.
export default function MemoryCard() {
  const [info, setInfo] = useState<MemoryInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/gb10/memory`);
      if (!res.ok) throw new Error('failed to load memory info');
      setInfo(await res.json());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  const pending = info?.dropCaches.pending ?? false;
  useEffect(() => {
    load();
    // Faster while a drop is waiting for the host, to show its result as soon as it lands.
    const interval = setInterval(load, pending ? 2000 : 5000);
    return () => clearInterval(interval);
  }, [load, pending]);

  const drop = async () => {
    setConfirming(false);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/gb10/memory/drop-caches`, { method: 'POST' });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `HTTP ${res.status}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    load();
  };

  if (failed || !info) return null;

  let gpuIndex = 0;
  const colored = info.segments.map((s) => ({ ...s, color: segmentColor(s, s.kind === 'gpu' ? gpuIndex++ : 0) }));
  const last = info.dropCaches.last;
  const usedPct = (info.usedBytes / info.totalBytes) * 100;

  return (
    <div className="bg-surface border border-line rounded-xl p-4 mb-6">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold tracking-tight inline-flex items-center gap-2">
          <MemoryStick size={15} strokeWidth={2} />
          Unified memory
        </h2>
        <span className="text-xs text-muted tabular-nums">
          {fmtGiB(info.usedBytes)} used · {fmtGiB(info.availableBytes)} available / {fmtGiB(info.totalBytes)}
        </span>
      </div>

      <div className="h-4 rounded-md overflow-hidden flex bg-hover" title={`${usedPct.toFixed(1)} % used`}>
        {colored
          .filter((s) => s.bytes > 0)
          .map((s, i) => (
            <div
              key={`${s.kind}-${i}`}
              className={`h-full ${s.color}`}
              style={{ width: `${(s.bytes / info.totalBytes) * 100}%` }}
              title={`${s.label}: ${fmtGiB(s.bytes)}`}
            />
          ))}
      </div>

      <div className="mt-3 grid grid-cols-1 lg:grid-cols-2 gap-x-6 gap-y-4">
        <div>
          {colored.map((s, i) => (
            <div key={`${s.kind}-${i}`} className="flex items-center justify-between gap-3 text-sm py-1">
              <span className="text-muted inline-flex items-center gap-2 min-w-0">
                <span className={`w-2.5 h-2.5 rounded-sm shrink-0 ${s.color}`} />
                <span className="truncate">
                  {s.kind === 'gpu' && <span className="text-[11px] font-semibold mr-1.5">CUDA</span>}
                  {s.label}
                </span>
              </span>
              <span className="font-medium tabular-nums">{fmtGiB(s.bytes)}</span>
            </div>
          ))}
          {info.gpuProcesses.length === 0 && (
            <p className="text-xs text-muted py-1">No CUDA process reported by nvidia-smi.</p>
          )}
          {info.swapTotalBytes ? (
            <div className="flex items-center justify-between gap-3 text-sm py-1 mt-1 border-t border-line">
              <span className="text-muted">Swap used</span>
              <span className="font-medium tabular-nums">
                {fmtGiB(info.swapUsedBytes)} <span className="text-muted font-normal">/ {fmtGiB(info.swapTotalBytes)}</span>
              </span>
            </div>
          ) : null}
        </div>

        <div>
          <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1.5">Largest processes (resident)</p>
          {info.topProcesses.map((p) => (
            <div key={p.pid} className="flex items-center justify-between gap-3 text-sm py-0.5">
              <span className="text-muted truncate">
                <span className="font-mono text-xs">{p.name ?? '?'}</span>
                <span className="ml-1.5 text-[11px]">pid {p.pid}</span>
              </span>
              <span className="font-medium tabular-nums">{fmtGiB(p.rssBytes)}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-3 pt-3 border-t border-line flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-muted leading-relaxed min-w-0">
          {info.dropCaches.stuck ? (
            <span className="text-amber-600 dark:text-amber-400">
              No host service picked up the request: install <code className="font-mono">gb10-drop-caches.path</code> (see README).
            </span>
          ) : pending ? (
            'Dropping the page cache on the host…'
          ) : last ? (
            <span className={last.status === 'failed' ? 'text-red-600 dark:text-red-400' : undefined}>
              Last drop {age(last.at)}:{' '}
              {last.status === 'ok'
                ? `${fmtGiB(last.freedBytes)} freed${last.dryRun ? ' (dry run)' : ''}`
                : `${last.status} (${last.detail})`}
            </span>
          ) : (
            'Page cache counts as available, but CUDA does not always reclaim it: drop it before loading a large model.'
          )}
          {error && <span className="block text-red-600 dark:text-red-400">{error}</span>}
        </div>
        <button
          onClick={() => setConfirming(true)}
          disabled={pending && !info.dropCaches.stuck}
          className="px-3 h-8 rounded-lg border border-line text-sm font-medium hover:bg-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
        >
          Drop page cache
        </button>
      </div>

      {confirming && (
        <ConfirmModal
          title="Drop the page cache?"
          message={`The host runs sync, then drops the page cache (${fmtGiB(info.reclaimableBytes)} reclaimable now). Nothing running is stopped and no data is lost; file reads are slower for a moment while the cache refills.`}
          confirmLabel="Drop cache"
          onConfirm={drop}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
