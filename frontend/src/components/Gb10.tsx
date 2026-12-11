import { useEffect, useState } from 'react';
import { HardDrive, Loader2, RotateCw, Thermometer, Wind, Zap } from 'lucide-react';
import StatCard from './StatCard';
import ConfirmModal from './ConfirmModal';
import MachineCard from './MachineCard';
import UpdatesCard from './UpdatesCard';
import FirmwareCard from './FirmwareCard';
import ThermalCard from './ThermalCard';
import StorageCard from './StorageCard';
import MemoryCard from './MemoryCard';
import HealthCard from './HealthCard';
import HistoryCard from './HistoryCard';
import ActivityCard from './ActivityCard';
import RebootCard from './RebootCard';
import type { Gb10Desired, Gb10SettingKey, Gb10State, Gb10Status, MachineInfo } from '../types';
import Insights from './Insights';

const API_BASE = '/api';
// Max frequency of the A725 cores: capping the X925 below it makes them the slow cores.
const CPU_CAP_FLOOR_MHZ = 2808;

const STATE_BADGE: Record<Gb10Status['state'], { label: string; className: string }> = {
  ok: { label: 'Configured', className: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  pending: { label: 'Pending', className: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  failed: { label: 'Failed', className: 'bg-red-500/10 text-red-600 dark:text-red-400' },
  skipped: { label: 'Skipped', className: 'bg-hover text-muted' },
  diverged: { label: 'Diverged', className: 'bg-orange-500/10 text-orange-600 dark:text-orange-400' },
  unverified: { label: 'Unverified', className: 'bg-hover text-muted' },
  unset: { label: 'Not configured', className: 'bg-hover text-muted' },
};

function fmtBytes(bytes: number | null): string {
  if (bytes == null) return 'N/A';
  const gib = bytes / 2 ** 30;
  return gib >= 0.1 ? `${gib.toFixed(1)} GiB` : `${(bytes / 2 ** 20).toFixed(1)} MiB`;
}

function fmtMhz(v: number | null): string {
  return v == null ? 'N/A' : `${v} MHz`;
}

function fmtNum(v: number | null): string {
  return v == null ? 'N/A' : String(v);
}

function fmtBool(v: boolean | null): string {
  return v == null ? 'N/A' : v ? 'On' : 'Off';
}

function Badge({ status }: { status: Gb10Status }) {
  const meta = STATE_BADGE[status.state];
  return (
    <div className="text-right shrink-0">
      <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wide ${meta.className}`}>
        {meta.label}
      </span>
      {status.message && <p className="mt-1 text-[11px] text-muted max-w-[200px]">{status.message}</p>}
    </div>
  );
}

// Fixed GPU cap presets (idea from MyDGX's gb10-clock-cap.sh): they only fill the input,
// Apply still goes through the usual desired/actual pipeline.
const GPU_PRESETS = [
  { label: 'Balanced', mhz: 2200, hint: 'Keeps nearly all decode speed (−1 % measured with vLLM) and cuts power and peaks.' },
  { label: 'Efficient', mhz: 1800, hint: 'Best energy per token reported on the GB10: decode is memory-bound, so speed drops little.' },
];

// The input is pre-filled with a suggested value even when nothing is stored: say so,
// otherwise the number reads like a cap already in place.
function UnsetHint({ status }: { status: Gb10Status }) {
  if (status.state !== 'unset') return null;
  return <p className="-mt-1 mb-3 text-xs text-muted">Not applied: suggested value only. Click Apply to set the cap.</p>;
}

function SettingCard({ title, badge, children }: { title: string; badge: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="bg-surface border border-line rounded-xl p-4">
      <div className="flex items-start justify-between gap-2 mb-3">
        <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
        {badge}
      </div>
      {children}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm py-1">
      <span className="text-muted">{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[11px] text-muted">{label}</p>
      <p className="text-sm font-medium tabular-nums">{value}</p>
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      disabled={disabled}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/30 disabled:opacity-40 disabled:cursor-not-allowed ${
        checked ? 'bg-accent' : 'bg-hover'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

const buttonClass =
  'px-3 h-9 rounded-lg border border-line text-sm font-medium hover:bg-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/20';
const inputClass =
  'h-9 px-2.5 rounded-lg border border-line bg-base text-sm tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/20 disabled:opacity-50 disabled:cursor-not-allowed';

export default function Gb10({
  onOpenApp,
  machine,
}: {
  onOpenApp?: (appId: string) => void;
  machine?: MachineInfo | null;
}) {
  const [state, setState] = useState<Gb10State | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reapplying, setReapplying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [showSwapConfirm, setShowSwapConfirm] = useState(false);
  const [seeded, setSeeded] = useState(false);
  const [clockInput, setClockInput] = useState('2100');
  const [swappinessInput, setSwappinessInput] = useState('10');
  const [cpuCapInput, setCpuCapInput] = useState('3000');

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch(`${API_BASE}/gb10/state`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load GB10 state');
        setState(data);
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to load GB10 state');
      } finally {
        setLoading(false);
      }
    };
    load();
    const interval = setInterval(load, 5000);
    return () => clearInterval(interval);
  }, []);

  // ponytail: seed the editable inputs once from the first load only, so the 5s poll
  // never clobbers text the user is mid-typing. Re-synced explicitly after every apply.
  useEffect(() => {
    if (state && !seeded) {
      setClockInput(String(state.desired.gpuClockLimitMhz ?? 2100));
      setSwappinessInput(String(state.desired.vmSwappiness ?? 10));
      setCpuCapInput(String(state.desired.cpuBigCoreMaxMhz ?? 3000));
      setSeeded(true);
    }
  }, [state, seeded]);

  const apply = async (patch: Partial<Pick<Gb10Desired, Gb10SettingKey>>) => {
    setSaving(true);
    setApplyError(null);
    try {
      const res = await fetch(`${API_BASE}/gb10/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Request failed');
      setState(data);
      setClockInput(String(data.desired.gpuClockLimitMhz ?? 2100));
      setSwappinessInput(String(data.desired.vmSwappiness ?? 10));
      setCpuCapInput(String(data.desired.cpuBigCoreMaxMhz ?? 3000));
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setSaving(false);
    }
  };

  const handleReapply = async () => {
    setReapplying(true);
    try {
      const res = await fetch(`${API_BASE}/gb10/reapply`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Reapply failed');
      setState(data);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Reapply failed');
    } finally {
      setReapplying(false);
    }
  };

  if (loading && !state) {
    return (
      <div className="flex-1 flex items-center justify-center py-24">
        <div className="animate-spin rounded-full h-8 w-8 border-2 border-line border-t-fg"></div>
      </div>
    );
  }

  const disabledAll = !state || !state.pipelineInstalled || saving;

  return (
    <div className="p-6 lg:p-8 overflow-y-auto">
      {loadError && (
        <div className="mb-6 p-4 rounded-lg border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 text-sm">
          {loadError}
        </div>
      )}

      {state && (
        <>
          {!state.pipelineInstalled && (
            <div className="mb-6 p-4 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400 text-sm">
              Host tuning pipeline not installed — settings below are read-only until the systemd units are
              installed (see README).
            </div>
          )}

          <MachineCard machine={machine ?? null} />

          <UpdatesCard />

          <FirmwareCard />

          <Insights onOpenApp={onOpenApp} />

          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold tracking-tight">GPU metrics</h2>
            <button onClick={handleReapply} disabled={reapplying} className={buttonClass}>
              {reapplying ? (
                <Loader2 size={14} strokeWidth={2} className="animate-spin" />
              ) : (
                <RotateCw size={14} strokeWidth={2} />
              )}
              Re-apply
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
            <StatCard
              title="GPU Temperature"
              value={state.actual.gpuTemperatureCelsius ?? 'N/A'}
              unit={state.actual.gpuTemperatureCelsius != null ? '°C' : undefined}
              color="red"
              icon={<Thermometer size={15} strokeWidth={2} />}
            />
            <StatCard
              title="Power Draw"
              value={state.actual.gpuPowerDrawWatts != null ? state.actual.gpuPowerDrawWatts.toFixed(1) : 'N/A'}
              unit={state.actual.gpuPowerDrawWatts != null ? 'W' : undefined}
              color="purple"
              icon={<Zap size={15} strokeWidth={2} />}
            />
            <StatCard
              title="SM Clock"
              value={state.actual.gpuClockCurrentMhz ?? 'N/A'}
              unit={state.actual.gpuClockCurrentMhz != null ? 'MHz' : undefined}
              color="blue"
              icon={<Wind size={15} strokeWidth={2} />}
            />
            <StatCard
              title="Swap used / total"
              value={fmtBytes(state.actual.swapUsedBytes)}
              subtitle={`of ${fmtBytes(state.actual.swapTotalBytes)}`}
              color="yellow"
              icon={<HardDrive size={15} strokeWidth={2} />}
            />
          </div>

          <HealthCard />

          <ThermalCard />

          <MemoryCard />

          <HistoryCard />

          <StorageCard />

          <h2 className="text-sm font-semibold tracking-tight mb-3">Settings</h2>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
            <SettingCard title="GPU clock cap" badge={<Badge status={state.status.gpuClockLimitMhz} />}>
              <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1.5">Desired</p>
              <div className="flex items-center gap-2 mb-3 flex-wrap">
                <input
                  type="number"
                  min={300}
                  max={3003}
                  value={clockInput}
                  onChange={(e) => setClockInput(e.target.value)}
                  disabled={disabledAll}
                  className={`w-24 ${inputClass}`}
                />
                <span className="text-xs text-muted">MHz</span>
                <button
                  onClick={() => apply({ gpuClockLimitMhz: Number(clockInput) })}
                  disabled={disabledAll || !Number.isFinite(Number(clockInput))}
                  className={buttonClass}
                >
                  Apply
                </button>
                <button
                  onClick={() => apply({ gpuClockLimitMhz: null })}
                  disabled={disabledAll || state.status.gpuClockLimitMhz.state === 'unset'}
                  className={buttonClass}
                >
                  Remove cap
                </button>
              </div>
              <div className="flex items-center gap-1.5 -mt-1 mb-3 flex-wrap">
                <span className="text-xs text-muted">Presets:</span>
                {GPU_PRESETS.map((p) => (
                  <button
                    key={p.mhz}
                    onClick={() => setClockInput(String(p.mhz))}
                    disabled={disabledAll}
                    title={`${p.hint} Fills the field; click Apply to set it.`}
                    className={`px-2 h-6 rounded-md border text-xs transition-colors disabled:opacity-50 ${
                      Number(clockInput) === p.mhz ? 'border-fg/40 bg-hover font-medium' : 'border-line text-muted hover:bg-hover'
                    }`}
                  >
                    {p.label} · {p.mhz}
                  </button>
                ))}
              </div>
              <UnsetHint status={state.status.gpuClockLimitMhz} />
              <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1.5">Actual</p>
              <div className="grid grid-cols-3 gap-2 mb-3">
                <MiniStat label="Current" value={fmtMhz(state.actual.gpuClockCurrentMhz)} />
                <MiniStat label="Applications" value={fmtMhz(state.actual.gpuClockApplicationsMhz)} />
                <MiniStat label="Max" value={fmtMhz(state.actual.gpuClockMaxMhz)} />
              </div>
              <div className="text-xs text-muted leading-relaxed border-t border-line pt-3 space-y-1">
                <p>
                  Root cause: a 14 W → 85 W power spike trips overcurrent protection (not a thermal throttle).
                  Power Limit: N/A on this GPU — the clock cap is the only lever.
                </p>
                <p>Community measurements, vs stock clock — different workloads, so watts don't compare across lines:</p>
                <p>
                  • 2100 MHz, ComfyUI video (GPU saturated): 85 W → ~50 W under load, 72–79°C (unchanged), no
                  more crashes.
                </p>
                <p>
                  • 2200 MHz, vLLM LLM serving (8-min average, GPU often idle in decode): 63 → 40 W, peak 90 →
                  78°C, −1% decode, −3.9% prefill.
                </p>
                <p>
                  • 1800 MHz: reported on the NVIDIA forum as the best energy per token for LLM decode, which is
                  bound by memory bandwidth rather than GPU clock.
                </p>
              </div>
            </SettingCard>

            <SettingCard title="CPU clock cap (X925 cores)" badge={<Badge status={state.status.cpuBigCoreMaxMhz} />}>
              <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1.5">Desired</p>
              <div className="flex items-center gap-2 mb-3 flex-wrap">
                <input
                  type="number"
                  min={CPU_CAP_FLOOR_MHZ}
                  max={5000}
                  value={cpuCapInput}
                  onChange={(e) => setCpuCapInput(e.target.value)}
                  disabled={disabledAll}
                  className={`w-24 ${inputClass}`}
                />
                <span className="text-xs text-muted">MHz</span>
                <button
                  onClick={() => apply({ cpuBigCoreMaxMhz: Number(cpuCapInput) })}
                  disabled={disabledAll || !Number.isInteger(Number(cpuCapInput)) || Number(cpuCapInput) < CPU_CAP_FLOOR_MHZ}
                  className={buttonClass}
                >
                  Apply
                </button>
                <button
                  onClick={() => apply({ cpuBigCoreMaxMhz: null })}
                  disabled={disabledAll || state.status.cpuBigCoreMaxMhz.state === 'unset'}
                  className={buttonClass}
                >
                  Remove cap
                </button>
              </div>
              <UnsetHint status={state.status.cpuBigCoreMaxMhz} />
              {Number(cpuCapInput) < CPU_CAP_FLOOR_MHZ && (
                <p className="-mt-1 mb-3 text-xs text-red-600 dark:text-red-400">
                  Minimum {CPU_CAP_FLOOR_MHZ} MHz, the A725 cores&apos; maximum.
                </p>
              )}
              <p className="text-xs font-medium text-muted uppercase tracking-wide mb-1.5">
                Actual{state.actual.cpuBigCores && <span className="normal-case tracking-normal"> · cpu{state.actual.cpuBigCores}</span>}
              </p>
              <div className="grid grid-cols-3 gap-2 mb-3">
                <MiniStat label="Current (max)" value={fmtMhz(state.actual.cpuBigCoreCurrentMhz)} />
                <MiniStat label="Cap read back" value={fmtMhz(state.actual.cpuBigCoreMaxMhz)} />
                <MiniStat label="Stock max" value={fmtMhz(state.actual.cpuBigCoreHwMaxMhz)} />
              </div>
              <div className="text-xs text-muted leading-relaxed border-t border-line pt-3 space-y-1">
                <p>
                  Adds to the GPU cap, it does not replace it: the GPU cap cuts the power spikes behind the
                  freezes, this one lowers the background heat. CPU and GPU share one power and thermal budget,
                  and while the GPU computes, vLLM leaves 2–3 X925 cores busy-waiting at 3.9 GHz.
                </p>
                <p>
                  Community measurement (GPU already at 1800 MHz): −10 to 15 W, peak 84–90°C → ~70°C, no
                  performance loss.
                </p>
                <p>
                  Never below {CPU_CAP_FLOOR_MHZ} MHz (the A725 cores&apos; max, below it threads migrate to the
                  wrong cores). Applied after <code className="font-mono">nv-cpu-governor</code>, and read back
                  from <code className="font-mono">scaling_max_freq</code>: Diverged means something rewrote it,
                  use Re-apply.
                </p>
              </div>
            </SettingCard>

            <SettingCard title="GPU persistence mode" badge={<Badge status={state.status.gpuPersistenceMode} />}>
              <Row
                label="Desired"
                value={
                  <Toggle
                    checked={state.desired.gpuPersistenceMode}
                    onChange={() => apply({ gpuPersistenceMode: !state.desired.gpuPersistenceMode })}
                    disabled={disabledAll}
                    label="GPU persistence mode"
                  />
                }
              />
              <Row label="Actual" value={fmtBool(state.actual.gpuPersistenceMode)} />
              <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
                Keeps the NVIDIA driver loaded between CUDA jobs instead of unloading it as soon as no
                process is using the GPU. Removes driver re-init latency at the start of every job and
                makes clock settings more stable over time. No meaningful downside. Already active on this
                machine.
              </p>
            </SettingCard>

            <SettingCard title="Swap" badge={<Badge status={state.status.swapDisabled} />}>
              <Row
                label="Desired: disable swap"
                value={
                  <Toggle
                    checked={state.desired.swapDisabled}
                    onChange={() => {
                      if (!state.desired.swapDisabled) setShowSwapConfirm(true);
                      else apply({ swapDisabled: false });
                    }}
                    disabled={disabledAll}
                    label="Disable swap"
                  />
                }
              />
              <Row label="Actual swap" value={`${fmtBytes(state.actual.swapUsedBytes)} / ${fmtBytes(state.actual.swapTotalBytes)}`} />
              <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
                On a unified-memory architecture (the 128 GB is shared between CPU and GPU), swap is
                actively harmful — under memory pressure the machine can silently hang instead of cleanly
                killing the offending process. Disabling it forces a clean, diagnosable OOM kill instead.
                Safeguard: disabling is refused if more than 512 MiB of swap is actually in use, since a
                swapoff in that state can trigger an immediate OOM kill.
              </p>
              <div className="mt-3 pt-3 border-t border-line flex items-center gap-2 flex-wrap">
                <label className="text-sm text-muted" htmlFor="vm-swappiness">
                  vm.swappiness
                </label>
                <input
                  id="vm-swappiness"
                  type="number"
                  min={0}
                  max={100}
                  value={swappinessInput}
                  onChange={(e) => setSwappinessInput(e.target.value)}
                  disabled={disabledAll}
                  className={`w-20 ${inputClass}`}
                />
                <button
                  onClick={() => apply({ vmSwappiness: Number(swappinessInput) })}
                  disabled={disabledAll || !Number.isFinite(Number(swappinessInput))}
                  className={buttonClass}
                >
                  Apply
                </button>
                <span className="text-xs text-muted ml-auto">Actual: {fmtNum(state.actual.vmSwappiness)}</span>
                <Badge status={state.status.vmSwappiness} />
              </div>
              <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
                Controls how eagerly the kernel evicts pages to swap (0 = avoids it as much as possible,
                100 = very aggressive, system default 60). Lowering it to 10 keeps pages in RAM; it is the
                gentler alternative to disabling swap entirely, recommended by the same NVIDIA source.
              </p>
              {applyError && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{applyError}</p>}
            </SettingCard>

            <SettingCard title="Thermal monitoring" badge={<Badge status={state.status.thermalMonitor} />}>
              <Row
                label="Desired"
                value={
                  <Toggle
                    checked={state.desired.thermalMonitor}
                    onChange={() => apply({ thermalMonitor: !state.desired.thermalMonitor })}
                    disabled={disabledAll}
                    label="Thermal monitoring"
                  />
                }
              />
              <Row label="Actual" value={fmtBool(state.actual.thermalMonitor)} />
              <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
                Logs GPU temperature, power draw and clock speed, along with RAM and swap, every 5 seconds
                to a log file. Purely diagnostic, no effect on performance — useful because the machine
                produces almost no usable error output when it freezes, so this log is often the only
                post-mortem trace. Runs the script configured in the{' '}
                <code className="font-mono">gb10-thermal-monitor</code> systemd unit.
              </p>
            </SettingCard>
          </div>

          <RebootCard />

          <ActivityCard />
        </>
      )}

      {showSwapConfirm && (
        <ConfirmModal
          title="Disable swap?"
          message="This disables swap on the host. If swap is currently in use, the backend will refuse the change."
          confirmLabel="Disable swap"
          onConfirm={() => {
            setShowSwapConfirm(false);
            apply({ swapDisabled: true });
          }}
          onCancel={() => setShowSwapConfirm(false)}
        />
      )}
    </div>
  );
}
