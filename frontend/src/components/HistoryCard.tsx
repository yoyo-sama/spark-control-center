import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, History } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { HistoryField, HistoryInfo } from '../types';

const API_BASE = '/api';
const RANGES: { id: HistoryInfo['range']; label: string; ms: number }[] = [
  { id: '1h', label: '1 h', ms: 3600e3 },
  { id: '6h', label: '6 h', ms: 6 * 3600e3 },
  { id: '24h', label: '24 h', ms: 24 * 3600e3 },
  { id: '7d', label: '7 d', ms: 7 * 24 * 3600e3 },
];

function fmtRate(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)} GB/s`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)} MB/s`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)} kB/s`;
  return `${v.toFixed(0)} B/s`;
}

interface Series {
  field: HistoryField;
  label: string;
  color: string;
}

interface ChartDef {
  title: string;
  series: Series[];
  fmt: (v: number) => string;
  tick?: (v: number) => string; // compact axis labels; fmt when absent
  domain?: [number, number];
}

// "200k", "1.5M", "800M": axis labels for byte rates, unit in the title.
function compact(v: number): string {
  if (v >= 1e9) return `${+(v / 1e9).toFixed(1)}G`;
  if (v >= 1e6) return `${+(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${+(v / 1e3).toFixed(0)}k`;
  return `${v.toFixed(0)}`;
}

const CHARTS: ChartDef[] = [
  { title: 'CPU and memory', fmt: (v) => `${v.toFixed(0)} %`, domain: [0, 100], series: [
    { field: 'cpu', label: 'CPU', color: '#0ea5e9' },
    { field: 'mem', label: 'Memory', color: '#8b5cf6' },
  ] },
  { title: 'GPU utilization', fmt: (v) => `${v.toFixed(0)} %`, domain: [0, 100], series: [{ field: 'gpuUtil', label: 'GPU', color: '#22c55e' }] },
  { title: 'GPU power', fmt: (v) => `${v.toFixed(1)} W`, tick: (v) => `${v.toFixed(0)} W`, series: [{ field: 'gpuPower', label: 'Power', color: '#f59e0b' }] },
  { title: 'Temperatures', fmt: (v) => `${v.toFixed(0)} °C`, series: [
    { field: 'gpuTemp', label: 'GPU', color: '#ef4444' },
    { field: 'hotC', label: 'Hottest zone', color: '#f97316' },
  ] },
  { title: 'Network (B/s)', fmt: fmtRate, tick: compact, series: [
    { field: 'netRx', label: 'In', color: '#06b6d4' },
    { field: 'netTx', label: 'Out', color: '#a855f7' },
  ] },
  { title: 'Disk I/O (B/s)', fmt: fmtRate, tick: compact, series: [
    { field: 'diskR', label: 'Read', color: '#14b8a6' },
    { field: 'diskW', label: 'Write', color: '#e11d48' },
  ] },
];

function tickFormat(range: HistoryInfo['range']) {
  return (t: number) => {
    const d = new Date(t);
    return range === '7d'
      ? d.toLocaleDateString([], { weekday: 'short', day: 'numeric' })
      : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };
}

function Chart({ def, info }: { def: ChartDef; info: HistoryInfo }) {
  const summary =
    def.series
      .map((s) => {
        const sum = info.summary[s.field];
        return sum ? `${def.series.length > 1 ? `${s.label}: ` : ''}avg ${def.fmt(sum.avg)}, max ${def.fmt(sum.max)}` : null;
      })
      .filter(Boolean)
      .join(' · ') || 'no data';
  return (
    <div className="border border-line rounded-lg p-3">
      <div className="mb-2">
        <h3 className="text-xs font-semibold tracking-tight">{def.title}</h3>
        <span className="block text-[11px] text-muted tabular-nums truncate" title={summary}>
          {summary}
        </span>
      </div>
      <ResponsiveContainer width="100%" height={140}>
        <LineChart data={info.points} margin={{ top: 4, right: 4, bottom: 0, left: -8 }}>
          <CartesianGrid stroke="var(--line)" vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            domain={[info.start, info.end]}
            scale="time"
            tick={{ fontSize: 10, fill: 'var(--muted)' }}
            tickLine={false}
            axisLine={{ stroke: 'var(--line)' }}
            tickFormatter={tickFormat(info.range)}
          />
          <YAxis
            tick={{ fontSize: 10, fill: 'var(--muted)' }}
            tickLine={false}
            axisLine={false}
            domain={def.domain ?? [0, 'auto']}
            width={48}
            tickFormatter={(v: number) => (def.tick ?? def.fmt)(v)}
          />
          <Tooltip
            contentStyle={{ backgroundColor: 'var(--elevated)', border: '1px solid var(--line)', borderRadius: 8, fontSize: 12 }}
            labelFormatter={(t) => new Date(Number(t)).toLocaleString()}
            formatter={(v, name) => [typeof v === 'number' ? def.fmt(v) : String(v), name]}
          />
          {def.series.map((s) => (
            <Line
              key={s.field}
              type="monotone"
              dataKey={s.field}
              name={s.label}
              stroke={s.color}
              strokeWidth={1.5}
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// Persistent telemetry history (one sample a minute, 7 days kept), with backward navigation.
export default function HistoryCard() {
  const [range, setRange] = useState<HistoryInfo['range']>('1h');
  const [end, setEnd] = useState<number | null>(null); // null = live, follows now
  const [info, setInfo] = useState<HistoryInfo | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams({ range });
      if (end !== null) q.set('end', String(end));
      const res = await fetch(`${API_BASE}/history?${q}`);
      if (!res.ok) throw new Error('failed to load history');
      setInfo(await res.json());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [range, end]);

  useEffect(() => {
    load();
    if (end !== null) return undefined; // a past window does not change
    const interval = setInterval(load, 60000);
    return () => clearInterval(interval);
  }, [load, end]);

  if (failed || !info) return null;

  const span = RANGES.find((r) => r.id === range)!.ms;
  const canGoBack = info.oldest !== null && info.start > info.oldest;
  const live = end === null;
  const shift = (dir: -1 | 1) => {
    const next = info.end + dir * span;
    setEnd(next >= Date.now() - 60e3 ? null : next);
  };

  return (
    <div className="bg-surface border border-line rounded-xl p-4 mb-6">
      <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
        <h2 className="text-sm font-semibold tracking-tight inline-flex items-center gap-2">
          <History size={15} strokeWidth={2} />
          History
          <span className="text-xs font-normal text-muted">
            {new Date(info.start).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })} →{' '}
            {live ? 'now' : new Date(info.end).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
          </span>
        </h2>
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => shift(-1)}
            disabled={!canGoBack}
            title="Earlier"
            className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-line hover:bg-hover disabled:opacity-40"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            onClick={() => shift(1)}
            disabled={live}
            title="Later"
            className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-line hover:bg-hover disabled:opacity-40"
          >
            <ChevronRight size={14} />
          </button>
          <div className="inline-flex rounded-md border border-line overflow-hidden ml-1">
            {RANGES.map((r) => (
              <button
                key={r.id}
                onClick={() => {
                  setRange(r.id);
                  setEnd(null);
                }}
                className={`px-2.5 h-7 text-xs ${range === r.id ? 'bg-hover font-semibold' : 'text-muted hover:bg-hover'}`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {info.samples === 0 ? (
        <p className="text-sm text-muted py-6 text-center">
          No sample in this window yet. The app records one sample a minute while it runs.
        </p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-3">
          {CHARTS.map((c) => (
            <Chart key={c.title} def={c} info={info} />
          ))}
        </div>
      )}

      <p className="mt-3 pt-3 border-t border-line text-xs text-muted leading-relaxed">
        One sample a minute, kept 7 days in the app&apos;s <code className="font-mono">scc-data</code> volume. Each point
        is the average of its interval ({Math.round(info.step / 60000)} min here); the header shows the average and the
        peak over the whole window. Gaps mean the app was stopped.
      </p>
    </div>
  );
}
