import { Activity } from 'lucide-react';
import { useEquipmentMetrics } from '../lib/queries';
import { MetricChart, type Metric } from './MetricChart';
import { Panel } from './ui';

type Load = { cpu?: number; mem?: number };
const percent = (field: keyof Load, label: string, color: string): Metric<Load> => ({ series: [{ label, color, pick: (r) => r[field] }], unit: ' %', digits: 0, max: 100 });
const CHARTS = [
  { key: 'cpu', label: 'CPU', color: '#34d399' },
  { key: 'mem', label: 'Mémoire', color: '#38bdf8' },
] as const;
// a poll every 5 minutes: two missed ones in a row cut the curve
const MAX_GAP_MS = 12.5 * 60_000;

// CPU and memory of an equipment over 48 h; nothing when its source reports none.
export function EquipmentLoad({ id }: { id: string }) {
  const { data } = useEquipmentMetrics(id);
  const samples = (data?.samples ?? []).map(({ sampledAt, ...report }) => ({ sampledAt, report }));
  const charts = CHARTS.filter((c) => samples.some((s) => s.report[c.key] !== undefined));
  if (!data || !charts.length) return null;
  return (
    <Panel title={<>CPU et mémoire<span className="text-xs font-normal text-muted">48 h</span></>} icon={Activity}>
      <div className="@container p-3 sm:p-4">
        <div className="grid gap-3 @2xl:grid-cols-2">
          {charts.map((c) => (
            <MetricChart key={c.key} samples={samples} cadence="5 min" maxGapMs={MAX_GAP_MS} metric={percent(c.key, c.label, c.color)} label={c.label} color={c.color} warning={data.warning} alert={data.alert} />
          ))}
        </div>
      </div>
    </Panel>
  );
}
