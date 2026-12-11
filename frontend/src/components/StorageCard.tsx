import { useEffect, useState } from 'react';
import { HardDrive } from 'lucide-react';
import type { DiskHealth, DiskUsage, DiskUsageItem, StorageDisk, StorageInfo } from '../types';

const API_BASE = '/api';

// Decimal units, like the capacity printed on the drive (df -h shows binary units).
function fmtSize(bytes: number | null): string {
  if (bytes == null) return 'N/A';
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let v = bytes;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i += 1;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(v >= 10 ? 1 : 2)} ${units[i]}`;
}

function usageClass(pct: number): string {
  if (pct >= 90) return 'bg-red-500';
  if (pct >= 75) return 'bg-amber-500';
  return 'bg-emerald-500';
}

function Field({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm py-1">
      <span className="text-muted">{label}</span>
      <span className="font-medium tabular-nums text-right">{value}</span>
    </div>
  );
}

const HEALTH_BADGE: Record<DiskHealth['status'], { label: string; cls: string }> = {
  ok: { label: 'Healthy', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' },
  warning: { label: 'Warning', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400' },
  critical: { label: 'Critical', cls: 'bg-red-500/15 text-red-700 dark:text-red-400' },
};

function num(v: number | null, unit = ''): string {
  return v == null ? 'N/A' : `${v.toLocaleString('en-US')}${unit}`;
}

function age(iso: string | null): string {
  if (!iso) return 'unknown time';
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (min < 1) return 'just now';
  if (min < 120) return `${min} min ago`;
  return `${Math.round(min / 60)} h ago`;
}

// SMART health of an NVMe drive, from the host snapshot (refreshed every 15 min).
function Health({ health }: { health: DiskHealth }) {
  const badge = HEALTH_BADGE[health.status];
  const spareLow =
    health.availableSparePct != null && health.spareThresholdPct != null && health.availableSparePct < health.spareThresholdPct;
  return (
    <div className="lg:col-span-2">
      <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1.5 flex items-center gap-2">
        Health (SMART)
        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold normal-case tracking-normal ${badge.cls}`}>{badge.label}</span>
        <span
          className={`normal-case tracking-normal font-normal ${health.stale ? 'text-amber-600 dark:text-amber-400' : ''}`}
          title={health.stale ? 'The nvme-smart timer has not refreshed this snapshot for over an hour' : undefined}
        >
          · read {age(health.generatedAt)}
          {health.stale && ' (stale)'}
        </span>
      </p>
      {health.reasons.length > 0 && (
        <p className={`text-sm mb-1 ${health.status === 'critical' ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>
          {health.reasons.join(' · ')}
        </p>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-6">
        <div>
          <Field label="Rated endurance used" value={num(health.percentUsed, ' %')} />
          <Field
            label="Available spare"
            value={
              <span className={spareLow ? 'text-red-600 dark:text-red-400' : undefined}>
                {num(health.availableSparePct, ' %')}
                {health.spareThresholdPct != null && <span className="text-muted font-normal"> (threshold {health.spareThresholdPct} %)</span>}
              </span>
            }
          />
          <Field label="Media errors" value={num(health.mediaErrors)} />
          <Field label="Error log entries" value={num(health.errorLogEntries)} />
          <Field
            label={<span title="Time spent above the warning / critical temperature">Time over temperature</span>}
            value={
              health.warningTempMinutes == null && health.criticalTempMinutes == null
                ? 'N/A'
                : `${num(health.warningTempMinutes)} / ${num(health.criticalTempMinutes)} min`
            }
          />
        </div>
        <div>
          <Field label="Power-on hours" value={num(health.powerOnHours, ' h')} />
          <Field label="Power cycles" value={num(health.powerCycles)} />
          <Field
            label={<span title="Power lost without a clean shutdown: hard resets, freezes, pulled plug">Unsafe shutdowns</span>}
            value={num(health.unsafeShutdowns)}
          />
          <Field label="Data written" value={fmtSize(health.bytesWritten)} />
          <Field label="Data read" value={fmtSize(health.bytesRead)} />
        </div>
      </div>
    </div>
  );
}

function Disk({ disk, smartInstalled }: { disk: StorageDisk; smartInstalled: boolean }) {
  const linkDowngraded = disk.maxInterface && disk.interface && disk.maxInterface !== disk.interface;
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-6 gap-y-4">
      <div>
        <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1.5">
          Drive <span className="normal-case tracking-normal font-mono">/dev/{disk.name}</span>
        </p>
        <Field label="Model" value={disk.model ?? 'N/A'} />
        <Field
          label="Technology"
          value={
            <>
              {disk.technology ?? 'N/A'}
              {disk.removable && <span className="ml-2 text-[11px] text-muted">removable</span>}
            </>
          }
        />
        <Field
          label="Interface"
          value={
            <span title={linkDowngraded ? `Link capable of ${disk.maxInterface}` : undefined}>
              {disk.interface ?? 'N/A'}
              {linkDowngraded && <span className="ml-2 text-[11px] text-amber-600 dark:text-amber-400">max {disk.maxInterface}</span>}
            </span>
          }
        />
        <Field label="Capacity" value={fmtSize(disk.sizeBytes)} />
        {disk.tempC != null && <Field label="Temperature" value={`${disk.tempC.toFixed(1)} °C`} />}
        {disk.firmware && <Field label="Firmware" value={<span className="font-mono text-xs">{disk.firmware}</span>} />}
        {disk.serial && <Field label="Serial" value={<span className="font-mono text-xs">{disk.serial}</span>} />}
      </div>

      <div>
        <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1.5">
          Partitions
          {disk.freeBytes != null && <span className="normal-case tracking-normal"> · {fmtSize(disk.freeBytes)} free</span>}
        </p>
        {disk.partitions.map((p) => {
          const pct = p.totalBytes && p.usedBytes != null ? (p.usedBytes / p.totalBytes) * 100 : null;
          return (
            <div key={p.name} className="py-1.5">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-muted">
                  <span className="font-mono text-xs">{p.mountPoint ?? p.name}</span>
                  {p.fsType && <span className="ml-1.5 text-[11px]">{p.fsType}</span>}
                </span>
                <span className="font-medium tabular-nums text-right">
                  {p.freeBytes != null ? (
                    <>
                      {fmtSize(p.freeBytes)} free <span className="text-muted font-normal">/ {fmtSize(p.totalBytes)}</span>
                    </>
                  ) : (
                    <span className="text-muted font-normal">{fmtSize(p.sizeBytes)}</span>
                  )}
                </span>
              </div>
              {pct != null && (
                <div className="mt-1 h-1.5 rounded-full bg-hover overflow-hidden" title={`${pct.toFixed(1)} % used`}>
                  <div className={`h-full ${usageClass(pct)}`} style={{ width: `${Math.min(100, pct)}%` }} />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {disk.health && <Health health={disk.health} />}
      {!disk.health && disk.name.startsWith('nvme') && (
        <p className="lg:col-span-2 text-xs text-muted">
          {smartInstalled
            ? 'SMART health unavailable: the host has neither nvme-cli nor smartctl (sudo apt install nvme-cli).'
            : 'SMART health: install the nvme-smart timer on the host (see README, “Storage health”).'}
        </p>
      )}
    </div>
  );
}

const USAGE_COLOR: Record<DiskUsageItem['category'], string> = {
  docker: 'bg-sky-500',
  models: 'bg-violet-500',
  home: 'bg-emerald-500',
  system: 'bg-zinc-400 dark:bg-zinc-500',
};
const USAGE_NAME: Record<DiskUsageItem['category'], string> = {
  docker: 'Docker',
  models: 'Models',
  home: 'Home',
  system: 'Other',
};

// What fills the root filesystem, from the host's hourly du (dgx-health.timer).
function Usage({ usage }: { usage: DiskUsage }) {
  const total = usage.fsTotalBytes;
  const items = usage.items.filter((i) => i.bytes > 0);
  if (!items.length) return null;
  const scale = total || items.reduce((s, i) => s + i.bytes, 0);
  return (
    <div className="mt-5 pt-4 border-t border-line">
      <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1.5 flex items-center gap-2">
        What uses the root filesystem
        <span className={`normal-case tracking-normal font-normal ${usage.stale ? 'text-amber-600 dark:text-amber-400' : ''}`}>
          · measured {age(usage.measuredAt)}
          {usage.stale ? ' (old: is dgx-health.timer running?)' : ''}
        </span>
      </p>
      <div className="h-3 rounded-full bg-hover overflow-hidden flex" role="img" aria-label="Root filesystem usage breakdown">
        {items.map((i) => (
          <div
            key={`${i.category}-${i.label}`}
            className={`${USAGE_COLOR[i.category]} h-full border-r border-surface last:border-r-0`}
            style={{ width: `${(i.bytes / scale) * 100}%` }}
            title={`${i.label}: ${fmtSize(i.bytes)}`}
          />
        ))}
      </div>
      <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-6">
        {items.map((i) => (
          <Field
            key={`${i.category}-${i.label}`}
            label={
              <span className="inline-flex items-center gap-2 min-w-0">
                <span className={`inline-block w-2 h-2 rounded-sm shrink-0 ${USAGE_COLOR[i.category]}`} />
                <span
                  className={`truncate ${/^[~/]/.test(i.label) ? 'font-mono text-xs' : ''}`}
                  title={i.path ?? undefined}
                >
                  {i.label}
                </span>
                <span className="text-[10px] uppercase tracking-wide">{USAGE_NAME[i.category]}</span>
              </span>
            }
            value={`${fmtSize(i.bytes)}${total ? ` · ${Math.round((i.bytes / total) * 100)} %` : ''}`}
          />
        ))}
        {total != null && usage.fsUsedBytes != null && (
          <Field label="Free" value={`${fmtSize(total - usage.fsUsedBytes)} of ${fmtSize(total)}`} />
        )}
      </div>
    </div>
  );
}

// Read-only. Disks from /sys/block, free space via statfs on a bind mount of each filesystem.
export default function StorageCard() {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch(`${API_BASE}/gb10/storage`);
        if (!res.ok) throw new Error('failed to load storage info');
        setInfo(await res.json());
        setFailed(false);
      } catch {
        setFailed(true);
      }
    };
    load();
    const interval = setInterval(load, 30000);
    return () => clearInterval(interval);
  }, []);

  // Same rule as ThermalCard: on failure the card disappears, the rest of the page is unaffected.
  if (failed || !info || info.disks.length === 0) return null;

  return (
    <div className="bg-surface border border-line rounded-xl p-4 mb-6">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold tracking-tight inline-flex items-center gap-2">
          <HardDrive size={15} strokeWidth={2} />
          Storage
        </h2>
        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wide bg-hover text-muted">
          Read-only
        </span>
      </div>

      <div className="space-y-5">
        {info.disks.map((d, i) => (
          <div key={d.name} className={i > 0 ? 'pt-4 border-t border-line' : undefined}>
            <Disk disk={d} smartInstalled={info.smart?.installed ?? false} />
          </div>
        ))}
      </div>

      {info.usage && <Usage usage={info.usage} />}

      <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
        Sizes in decimal units (1 TB = 10¹² bytes), as printed on the drive; <code className="font-mono">df -h</code> shows
        binary units (TiB). Free space is what a regular user can still write, like df&apos;s “Avail”. A partition
        whose filesystem is not mounted into the app (such as the EFI partition) shows its size only. SMART health
        comes from a host snapshot refreshed every 15 minutes; “unsafe shutdowns” counts every power loss without a
        clean shutdown, freezes and forced resets included. The root filesystem breakdown is measured hourly by
        the host with <code className="font-mono">du</code> (low priority); model folders are counted once, not again
        in their home.
      </p>
    </div>
  );
}
