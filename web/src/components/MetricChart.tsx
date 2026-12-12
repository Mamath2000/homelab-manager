import { useState } from 'react';
import { dateTime } from '../lib/format';

// Curve of a measure over time with its warning and alert thresholds (health of a host, load of an equipment).
type Series<R> = { label: string; color: string; width?: number; pick: (report: R) => number | undefined };
export type Metric<R> = { series: Series<R>[]; unit: string; digits: number; max?: number };

export function MetricChart<R>({ samples: allSamples, cadence, maxGapMs = Infinity, metric, label, color, warning, alert }: {
  samples: { sampledAt: string; report: R }[];
  cadence: string; // sampling period, shown under the curve
  maxGapMs?: number; // the curve is cut over a longer silence
  metric: Metric<R>;
  label: string;
  color: string;
  warning?: number;
  alert?: number;
}) {
  const [hover, setHover] = useState<{ index: number; x: number } | null>(null);
  const samples = allSamples.filter((sample) => metric.series.some((s) => s.pick(sample.report) !== undefined));
  const valuesOf = (sample: { sampledAt: string; report: R }) => metric.series.map((s) => s.pick(sample.report));
  const top = metric.max ?? Math.max(1.5, Math.ceil(Math.max(alert ?? 0, ...samples.flatMap((sample) => valuesOf(sample).filter((v): v is number => v !== undefined))) * 4) / 4);
  const ticks = metric.max ? [0, 25, 50, 75, 100] : [0, 0.25, 0.5, 0.75, 1].map((f) => Number((f * top).toFixed(2)));
  const format = (n: number | undefined) => (n === undefined ? '—' : `${n.toFixed(metric.digits)}${metric.unit}`);
  if (samples.length < 2) return <div className="flex h-64 items-center justify-center text-sm text-muted">En attente de mesures.</div>;

  const plot = { left: 44, right: 480, top: 20, bottom: 268 };
  const firstAt = new Date(samples[0].sampledAt).getTime();
  const lastAt = new Date(samples[samples.length - 1].sampledAt).getTime();
  const span = Math.max(1, lastAt - firstAt);
  const x = (time: number) => plot.left + ((time - firstAt) / span) * (plot.right - plot.left);
  const y = (value: number) => plot.bottom - (Math.max(0, Math.min(top, value)) / top) * (plot.bottom - plot.top);
  // one list of points per stretch without silence
  const segmentsOf = (index: number) => {
    const segments: [number, number][][] = [];
    let previous = -Infinity;
    for (const sample of samples) {
      const v = valuesOf(sample)[index];
      if (v === undefined) continue;
      const at = new Date(sample.sampledAt).getTime();
      if (!segments.length || at - previous > maxGapMs) segments.push([]);
      segments[segments.length - 1].push([x(at), y(v)]);
      previous = at;
    }
    return segments;
  };
  const current = samples[samples.length - 1];
  const hovered = hover ? samples[hover.index] : null;
  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const svgX = ((event.clientX - bounds.left) / bounds.width) * 500;
    const ratio = Math.max(0, Math.min(1, (svgX - plot.left) / (plot.right - plot.left)));
    const pointerTime = firstAt + ratio * span;
    let index = 0;
    for (let i = 1; i < samples.length; i++) {
      if (Math.abs(new Date(samples[i].sampledAt).getTime() - pointerTime) < Math.abs(new Date(samples[index].sampledAt).getTime() - pointerTime)) index = i;
    }
    setHover({ index, x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) });
  };
  return (
    <div className="min-w-0 rounded-md border border-line bg-raised/20 p-3 sm:p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium" style={{ color }}>{label}</span>
        <span className="flex gap-2 font-mono text-sm text-zinc-100">
          {metric.series.map((s, i) => <span key={s.label} style={metric.series.length > 1 ? { color: s.color } : undefined}>{format(valuesOf(current)[i])}</span>)}
        </span>
      </div>
      <div className="relative">
      {hovered && hover && <div className="pointer-events-none absolute top-2 z-10 min-w-32 rounded-md border border-line bg-panel/95 px-2.5 py-2 text-xs shadow-lg" style={{ left: `${Math.min(hover.x * 100, 72)}%` }}>
        <strong className="mb-1 block text-zinc-100">{dateTime(hovered.sampledAt)}</strong>
        {metric.series.map((s, i) => <span key={s.label} className="block"><span className="text-muted">{metric.series.length > 1 ? s.label : label}</span><span className="ml-2 font-mono" style={{ color: metric.series.length > 1 ? s.color : undefined }}>{format(valuesOf(hovered)[i])}</span></span>)}
      </div>}
      <svg
        viewBox="0 0 500 300"
        role="img"
        aria-label={`Historique ${label} avec seuils`}
        className="h-[min(48vh,22rem)] min-h-56 w-full touch-none"
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHover(null)}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={plot.left} x2={plot.right} y1={y(tick)} y2={y(tick)} stroke="currentColor" className="text-line" strokeDasharray={tick === 0 ? undefined : '4 6'} />
            <text x="4" y={y(tick) + 4} fill="currentColor" className="text-muted" fontSize="12">{tick}{metric.unit.trim()}</text>
          </g>
        ))}
        {warning !== undefined && <line x1={plot.left} x2={plot.right} y1={y(warning)} y2={y(warning)} stroke="#fbbf24" strokeWidth="1.25" strokeDasharray="8 5" opacity="0.8" />}
        {alert !== undefined && <line x1={plot.left} x2={plot.right} y1={y(alert)} y2={y(alert)} stroke="#f87171" strokeWidth="1.25" strokeDasharray="8 5" opacity="0.8" />}
        {metric.series.map((s, i) => segmentsOf(i).map((points, n) => points.length === 1
          // a lone sample between two silences has no line to draw
          ? <circle key={`${s.label}-${n}`} cx={points[0][0]} cy={points[0][1]} r="2" fill={s.color} />
          : <polyline key={`${s.label}-${n}`} points={points.map((p) => p.join(',')).join(' ')} fill="none" stroke={s.color} strokeWidth={s.width ?? (metric.series.length > 1 ? 1.75 : 3)} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />))}
        {hovered && hover && <>
          <line x1={x(new Date(hovered.sampledAt).getTime())} x2={x(new Date(hovered.sampledAt).getTime())} y1={plot.top} y2={plot.bottom} stroke="currentColor" className="text-zinc-400" strokeDasharray="3 4" />
          {metric.series.map((s, i) => { const v = valuesOf(hovered)[i]; return v === undefined ? null : <circle key={s.label} cx={x(new Date(hovered.sampledAt).getTime())} cy={y(v)} r="4" fill={s.color} stroke="#18181b" strokeWidth="2" />; })}
        </>}
      </svg>
      </div>
      <div className="ml-11 mr-1 flex justify-between text-[10px] text-muted">
        <span>{dateTime(firstAt)}</span><span>{dateTime(lastAt)}</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
        {warning !== undefined && <span className="text-amber-300">┄ Warning {warning}{metric.unit.trim()}</span>}
        {alert !== undefined && <span className="text-red-300">┄ Alerte {alert}{metric.unit.trim()}</span>}
        <span className="ml-auto text-muted">{samples.length} mesures · {cadence}</span>
      </div>
    </div>
  );
}
