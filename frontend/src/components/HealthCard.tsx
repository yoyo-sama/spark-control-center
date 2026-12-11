import { useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import type { HealthCheck, HealthInfo } from '../types';

const API_BASE = '/api';

const DOT: Record<HealthCheck['status'], string> = {
  ok: 'bg-emerald-500',
  warning: 'bg-amber-500',
  critical: 'bg-red-500',
  unknown: 'bg-zinc-400',
};

const SUMMARY: Record<'ok' | 'warning' | 'critical', { label: string; cls: string }> = {
  ok: { label: 'All checks pass', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' },
  warning: { label: 'Needs attention', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400' },
  critical: { label: 'Problem', cls: 'bg-red-500/15 text-red-700 dark:text-red-400' },
};

function age(iso: string | null): string {
  if (!iso) return 'never';
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (min < 1) return 'just now';
  if (min < 120) return `${min} min ago`;
  return `${Math.round(min / 60)} h ago`;
}

function Row({ c }: { c: HealthCheck }) {
  const flagged = c.status === 'warning' || c.status === 'critical';
  return (
    <div className="py-1.5" title={!flagged && c.detail ? c.detail : undefined}>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-muted inline-flex items-center gap-2 min-w-0">
          <span className={`w-2 h-2 rounded-full shrink-0 ${DOT[c.status]}`} />
          {c.label}
        </span>
        <span className="font-medium tabular-nums text-right truncate">{c.value}</span>
      </div>
      {flagged && c.detail && (
        <p className={`mt-0.5 ml-4 text-xs ${c.status === 'critical' ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>
          {c.detail}
        </p>
      )}
    </div>
  );
}

// Read-only platform checks: NVIDIA stack, kernel, host state from the dgx-health timer.
export default function HealthCard() {
  const [info, setInfo] = useState<HealthInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch(`${API_BASE}/health`);
        if (!res.ok) throw new Error('failed to load health');
        setInfo(await res.json());
        setFailed(false);
      } catch {
        setFailed(true);
      }
    };
    load();
    const interval = setInterval(load, 60000);
    return () => clearInterval(interval);
  }, []);

  if (failed || !info) return null;

  const worst = info.checks.some((c) => c.status === 'critical')
    ? 'critical'
    : info.checks.some((c) => c.status === 'warning')
      ? 'warning'
      : 'ok';
  const groups = [...new Set(info.checks.map((c) => c.group))];

  return (
    <div className="bg-surface border border-line rounded-xl p-4 mb-6">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold tracking-tight inline-flex items-center gap-2">
          <Activity size={15} strokeWidth={2} />
          Platform health
        </h2>
        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${SUMMARY[worst].cls}`}>{SUMMARY[worst].label}</span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-x-6 gap-y-3">
        {groups.map((g) => (
          <div key={g}>
            <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1">{g}</p>
            {info.checks.filter((c) => c.group === g).map((c) => (
              <Row key={c.id} c={c} />
            ))}
          </div>
        ))}
      </div>

      <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
        {info.snapshot.installed ? (
          <span className={info.snapshot.stale ? 'text-amber-600 dark:text-amber-400' : undefined}>
            Xid, DKMS, reboot, services and packages read by the host {age(info.snapshot.generatedAt)}
            {info.snapshot.stale && ' (stale: the dgx-health timer stopped)'}.
          </span>
        ) : (
          <>Xid, DKMS, reboot, services and packages need the dgx-health timer on the host (README, “Platform health”).</>
        )}{' '}
        Hover a line for details.
      </p>
    </div>
  );
}
