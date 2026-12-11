import { useCallback, useEffect, useState } from 'react';
import { Power } from 'lucide-react';
import ConfirmModal from './ConfirmModal';
import type { RebootStatus } from '../types';

const API_BASE = '/api';

const LAST_LABEL: Record<NonNullable<RebootStatus['last']>['status'], string> = {
  waiting: 'Waiting for the GPU to be idle and cool',
  rebooting: 'Last reboot',
  cancelled: 'Last request cancelled',
  skipped: 'Last request refused by the host',
  failed: 'Last reboot failed',
  done: 'Last request ran in dry-run (nothing rebooted)',
};

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : '';
}

// Safe reboot: the host waits until the GPU is idle and cool (at most 5 min), then reboots.
export default function RebootCard() {
  const [status, setStatus] = useState<RebootStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set once the host says "rebooting": the app goes away with the machine.
  const [gone, setGone] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/gb10/reboot`);
      if (!res.ok) throw new Error('failed to load reboot status');
      setStatus(await res.json());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  const busy = !!status && ((status.pending && !status.stuck) || status.waiting);
  useEffect(() => {
    load();
    const interval = setInterval(load, busy ? 2000 : 15000);
    return () => clearInterval(interval);
  }, [load, busy]);

  const post = async (url: string, body?: object) => {
    setError(null);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `HTTP ${res.status}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    load();
  };

  useEffect(() => {
    if (status?.last?.status === 'rebooting' && !status.last.dryRun && busy === false && status.last.updatedAt) {
      // A "rebooting" result younger than 2 min: the machine is going down right now.
      if (Date.now() - Date.parse(status.last.updatedAt) < 120000) setGone(true);
    }
  }, [status, busy]);

  if (failed && !gone) return null;
  if (!status) return null;

  const last = status.last;
  const gpu = last?.gpu;

  return (
    <div className="bg-surface border border-line rounded-xl p-4 mb-6">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold tracking-tight inline-flex items-center gap-2">
          <Power size={15} strokeWidth={2} />
          Reboot
        </h2>
        <div className="flex items-center gap-2">
          {busy && (
            <button
              onClick={() => post(`${API_BASE}/gb10/reboot/cancel`)}
              className="px-3 h-8 rounded-lg border border-line text-xs font-medium hover:bg-hover transition-colors"
            >
              Cancel
            </button>
          )}
          <button
            onClick={() => setConfirming(true)}
            disabled={busy || gone}
            className="px-3 h-8 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 disabled:hover:bg-red-600 text-white text-xs font-medium transition-colors"
          >
            Reboot the machine…
          </button>
        </div>
      </div>

      {gone ? (
        <p className="text-sm">
          The machine is rebooting. This page will come back by itself once the app restarts (usually 2 to 3
          minutes).
        </p>
      ) : (
        <>
          {status.pending && !status.stuck && !status.waiting && (
            <p className="text-sm">Request sent, waiting for the host to pick it up…</p>
          )}
          {status.stuck && (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              The request has not been picked up for 2 minutes: the <code className="font-mono">gb10-reboot.path</code>{' '}
              unit is probably not installed on the host (see README, “Safe reboot”). Cancel it to clear it.
            </p>
          )}
          {last && (status.waiting || !status.pending) && (
            <p className="text-sm">
              <span className={last.status === 'failed' || last.status === 'skipped' ? 'text-amber-700 dark:text-amber-400' : ''}>
                {LAST_LABEL[last.status]}
              </span>
              {status.waiting && last.waitedS != null && <span className="text-muted"> · {last.waitedS} s</span>}
              {!status.waiting && last.updatedAt && <span className="text-muted"> · {when(last.updatedAt)}</span>}
              {gpu && status.waiting && (
                <span className="text-muted tabular-nums">
                  {' '}
                  · GPU {gpu.util ?? '?'} %, {gpu.tempC ?? '?'} °C, {gpu.powerW ?? '?'} W
                </span>
              )}
              {last.detail && <span className="block text-xs text-muted mt-0.5">{last.detail}</span>}
            </p>
          )}
          {error && <p className="text-sm text-red-600 dark:text-red-400 mt-1">{error}</p>}
          <p className="mt-2 text-xs text-muted leading-relaxed">
            The host waits until the GPU is idle (≤ 10 %) and cool (≤ 60 °C) for 15 seconds, at most 5 minutes, then
            reboots with <code className="font-mono">systemctl reboot</code>. Running containers stop with the
            machine. The app has no login: anyone who can open it can use this button.
          </p>
        </>
      )}

      {confirming && (
        <ConfirmModal
          title="Reboot the GB10?"
          message="Every running job, container and SSH session stops. The host first waits for the GPU to be idle and cool (up to 5 minutes), then reboots. You can cancel while it waits."
          confirmLabel="Reboot"
          onConfirm={() => {
            setConfirming(false);
            post(`${API_BASE}/gb10/reboot`, { confirm: 'reboot' });
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
