import { useEffect, useState } from 'react';
import { ScrollText } from 'lucide-react';
import type { AuditEntry } from '../types';

const API_BASE = '/api';
const SHOWN = 8;

function fmtDetail(d: AuditEntry['detail']): string | null {
  if (!d) return null;
  return Object.entries(d)
    .map(([k, v]) => `${k} = ${v === null ? 'unset' : String(v)}`)
    .join(', ');
}

// Audit trail of the changes made from this console (read from /api/audit).
export default function ActivityCard() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch(`${API_BASE}/audit?limit=200`);
        if (!res.ok) throw new Error('failed to load audit');
        setEntries((await res.json()).entries);
      } catch {
        setFailed(true);
      }
    };
    load();
    const interval = setInterval(load, 15000);
    return () => clearInterval(interval);
  }, []);

  if (failed || !entries) return null;
  const shown = showAll ? entries : entries.slice(0, SHOWN);

  return (
    <div className="bg-surface border border-line rounded-xl p-4 mb-6">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold tracking-tight inline-flex items-center gap-2">
          <ScrollText size={15} strokeWidth={2} />
          Activity log
        </h2>
        <span className="text-xs text-muted">{entries.length ? `${entries.length} recent` : ''}</span>
      </div>

      {entries.length === 0 ? (
        <p className="text-sm text-muted">No change made from this console yet.</p>
      ) : (
        <div className="divide-y divide-line">
          {shown.map((e, i) => {
            const detail = fmtDetail(e.detail);
            return (
              <div key={`${e.t}-${i}`} className="py-1.5 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate">
                    <span className={`inline-block w-2 h-2 rounded-full mr-2 ${e.ok ? 'bg-emerald-500' : 'bg-red-500'}`} />
                    {e.action}
                    {e.target && <span className="ml-1.5 font-mono text-xs text-muted">{e.target}</span>}
                  </span>
                  <span className="text-xs text-muted tabular-nums shrink-0" title={`${e.method} ${e.path} → ${e.status} in ${e.ms} ms${e.client ? ` · from ${e.client}` : ''}`}>
                    {new Date(e.t).toLocaleString([], { dateStyle: 'short', timeStyle: 'medium' })}
                  </span>
                </div>
                {(detail || e.error) && (
                  <p className={`ml-4 text-xs ${e.ok ? 'text-muted' : 'text-red-600 dark:text-red-400'} truncate`} title={e.error ?? detail ?? undefined}>
                    {e.error ?? detail}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
      {entries.length > SHOWN && (
        <button onClick={() => setShowAll(!showAll)} className="mt-1.5 text-xs font-medium text-accent hover:underline">
          {showAll ? 'Show less' : `Show all (${entries.length})`}
        </button>
      )}

      <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
        Every change made through this console is recorded with its outcome (settings, containers, deploys, config
        edits, cache drops), in the app&apos;s <code className="font-mono">scc-data</code> volume. Only safe details are
        kept: no tokens, no file contents. Hover the time for the request.
      </p>
    </div>
  );
}
