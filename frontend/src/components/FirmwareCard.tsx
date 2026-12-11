import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Cpu } from 'lucide-react';
import type { FirmwareInfo } from '../types';

const API_BASE = '/api';

function Field({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm py-1">
      <span className="text-muted min-w-0 truncate">{label}</span>
      <span className="font-medium tabular-nums text-right">{value}</span>
    </div>
  );
}

// Read-only: firmware versions (fwupd devices, ConnectX NICs), pending firmware updates,
// installed versions of the key platform packages (collapsed).
export default function FirmwareCard() {
  const [info, setInfo] = useState<FirmwareInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [showPackages, setShowPackages] = useState(false);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch(`${API_BASE}/firmware`);
        if (!res.ok) throw new Error('failed to load firmware');
        setInfo(await res.json());
      } catch {
        setFailed(true);
      }
    };
    load();
  }, []);

  if (failed || !info) return null;
  if (!info.snapshotInstalled && info.connectx.length === 0) return null;

  return (
    <div className="bg-surface border border-line rounded-xl p-4 mb-6">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold tracking-tight inline-flex items-center gap-2">
          <Cpu size={15} strokeWidth={2} />
          Firmware
        </h2>
        {info.pendingFirmware > 0 ? (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400">
            {info.pendingFirmware} update{info.pendingFirmware > 1 ? 's' : ''} available
          </span>
        ) : info.fwupd ? (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
            Up to date
          </span>
        ) : null}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-6 gap-y-3">
        <div>
          <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1">Devices (fwupd)</p>
          {info.fwupd === null ? (
            <p className="text-xs text-muted py-1">
              {info.snapshotInstalled
                ? 'fwupd is not available on the host.'
                : 'Needs the dgx-health timer on the host (README, “Platform health”).'}
            </p>
          ) : info.fwupd.length === 0 ? (
            <p className="text-xs text-muted py-1">No updatable device reported.</p>
          ) : (
            info.fwupd.map((d, i) => (
              <div key={`${d.name}-${i}`}>
                <Field
                  label={
                    <span title={[d.vendor, d.plugin].filter(Boolean).join(' · ') || undefined}>{d.name ?? 'Unknown device'}</span>
                  }
                  value={
                    <span className="font-mono text-xs">
                      {d.version ?? 'N/A'}
                      {d.update && <span className="text-amber-600 dark:text-amber-400"> → {d.update.version}</span>}
                    </span>
                  }
                />
                {d.update?.summary && (
                  <p className="-mt-0.5 mb-1 text-xs text-amber-600 dark:text-amber-400">
                    {d.update.summary}
                    {d.update.urgency && ` (urgency: ${d.update.urgency})`}
                  </p>
                )}
              </div>
            ))
          )}
        </div>
        <div>
          <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1">Network adapters</p>
          {info.connectx.length === 0 ? (
            <p className="text-xs text-muted py-1">No ConnectX adapter found.</p>
          ) : (
            info.connectx.map((c) => (
              <div key={`${c.boardId}-${c.firmware}`}>
                <Field label={c.model} value={<span className="font-mono text-xs">{c.firmware}</span>} />
                <p className="-mt-0.5 mb-1 text-xs text-muted">
                  PSID <span className="font-mono">{c.boardId ?? 'N/A'}</span> · {c.devices.length} port{c.devices.length > 1 ? 's' : ''}
                  {c.interfaces.length > 0 && <> · <span className="font-mono">{c.interfaces.join(', ')}</span></>}
                </p>
              </div>
            ))
          )}
        </div>
      </div>

      {info.packages && info.packages.length > 0 && (
        <div className="mt-3 pt-3 border-t border-line">
          <button
            onClick={() => setShowPackages(!showPackages)}
            className="inline-flex items-center gap-1 text-xs font-medium text-muted uppercase tracking-wide hover:text-fg"
          >
            {showPackages ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            Installed versions ({info.packages.length})
          </button>
          {showPackages && (
            <div className="mt-1.5 grid grid-cols-1 lg:grid-cols-2 gap-x-6">
              {info.packages.map((p) => (
                <Field key={p.name} label={<span className="font-mono text-xs">{p.name}</span>} value={<span className="font-mono text-xs">{p.version}</span>} />
              ))}
            </div>
          )}
        </div>
      )}

      <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
        Pending updates come from fwupd&apos;s cached metadata (refreshed by the host&apos;s fwupd-refresh.timer). Install
        with <code className="font-mono">sudo fwupdmgr update</code> or from the DGX Dashboard; this console only reports.
        ConnectX firmware is read from sysfs; NVIDIA ships its updates with DGX OS releases.
      </p>
    </div>
  );
}
