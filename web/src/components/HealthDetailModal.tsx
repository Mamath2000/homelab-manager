import type { ReactNode } from 'react';
import { ChartLine, HardDrive, Layers, Thermometer } from 'lucide-react';
import { formatBytes } from '../lib/backups';
import { hasHealthRaid, loadTextClass, visibleHealthVolumes, type HealthSettings, type HealthSnapshot, type HealthSystem } from '../lib/api';
import { dateTime } from '../lib/format';
import { MetricChart, type Metric } from './MetricChart';
import { RaidArrays } from './RaidArrays';
import { Badge, Modal } from './ui';

type Sample = { sampledAt: string; report: HealthSystem };
const percentMetric = (field: 'cpuPercent' | 'memPercent', label: string, color: string): Metric<HealthSystem> => ({ series: [{ label, color, pick: (report) => report[field] }], unit: ' %', digits: 1, max: 100 });
// load / CPU count (1 = every CPU busy); the scale follows the data and the thresholds. load5, the alert's basis, is the thick curve.
const ratio = (load: number | undefined, report: HealthSystem) => (load !== undefined && report.cpuCount ? load / report.cpuCount : undefined);
const loadMetric: Metric<HealthSystem> = {
  series: [
    { label: '1 min', color: '#fb923c', pick: (r) => ratio(r.load1, r) },
    { label: '5 min', color: '#fbbf24', width: 3, pick: (r) => ratio(r.load5, r) },
    { label: '15 min', color: '#a78bfa', pick: (r) => ratio(r.load15, r) },
  ],
  unit: '',
  digits: 2,
};

export function HealthDetailModal({ open, onClose, hostName, cluster, health, samples, settings, historyError, virtualized = false, noDisks = false, smartSetup }: {
  open: boolean;
  onClose: () => void;
  hostName: string;
  cluster?: string; // corosync cluster of a Proxmox node, shown with its Ceph state
  health?: HealthSnapshot | null;
  samples: Sample[];
  settings?: HealthSettings;
  historyError?: string;
  virtualized?: boolean;
  noDisks?: boolean;
  smartSetup?: ReactNode;
}) {
  const system = health?.system;
  const volumes = visibleHealthVolumes(health?.disks?.volumes ?? []);
  const smartDisks = health?.smart?.disks ?? [];
  const raid = health?.raid;
  const raidCount = raid ? raid.arrays.length + (raid.unraid ? 1 : 0) + (raid.ceph ? 1 : 0) : 0;
  const cadence = `${settings?.systemIntervalSeconds ?? 30} s`;
  const hasLoadSamples = samples.some((sample) => loadMetric.series.some((series) => series.pick(sample.report) !== undefined));
  return (
    <Modal open={open} onClose={onClose} title={`Détail Santé · ${hostName}`} wide="screen-wide" scroll>
      <div className="space-y-5">
        <section>
          <div className="mb-3 flex items-center gap-2 text-sm font-medium text-zinc-100"><ChartLine className="h-4 w-4 text-emerald-300" />CPU, mémoire et charge · dernière heure</div>
          <div className={`grid gap-3 lg:grid-cols-2 ${hasLoadSamples ? 'xl:grid-cols-3' : 'xl:grid-cols-2'}`}>
            <MetricChart samples={samples} cadence={cadence} metric={percentMetric('cpuPercent', 'CPU', '#34d399')} label="CPU" color="#34d399" warning={settings?.cpuWarningThreshold} alert={settings?.cpuAlertThreshold} />
            <MetricChart samples={samples} cadence={cadence} metric={percentMetric('memPercent', 'Mémoire', '#38bdf8')} label="Mémoire" color="#38bdf8" warning={settings?.memoryWarningThreshold} alert={settings?.memoryAlertThreshold} />
            {hasLoadSamples && (
              <MetricChart samples={samples} cadence={cadence} metric={loadMetric} label="Charge / CPU" color="#fbbf24" warning={settings?.loadWarningThreshold} alert={settings?.loadAlertThreshold} />
            )}
          </div>
          {settings && <p className="mt-2 text-right text-[11px] text-muted">Seuils maintenus {settings.systemSustainedMinutes ? `${settings.systemSustainedMinutes} min` : 'sans temporisation'} (charge : {settings.loadSustainedMinutes ? `${settings.loadSustainedMinutes} min` : 'sans temporisation'}) · collecte toutes les {settings.systemIntervalSeconds} s</p>}
          {historyError && <p className="mt-2 text-xs text-amber-300">Historique indisponible : {historyError}</p>}
        </section>

        {system && (
          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-md border border-line bg-raised/20 p-3">
              <p className="text-xs text-muted">CPU actuel</p><p className="mt-1 font-mono text-lg text-emerald-300">{system.cpuPercent.toFixed(1)} %</p>
            </div>
            <div className="rounded-md border border-line bg-raised/20 p-3">
              <p className="text-xs text-muted">Mémoire utilisée</p><p className="mt-1 font-mono text-lg text-sky-300">{system.memPercent.toFixed(1)} %</p><p className="text-[11px] text-muted">{formatBytes(system.memUsed)} / {formatBytes(system.memTotal)}</p>
            </div>
            {system.load1 !== undefined && (
              <div className="rounded-md border border-line bg-raised/20 p-3">
                <p className="text-xs text-muted">Charge Unix · 1 / 5 / 15 min</p><p className="mt-1 flex flex-wrap gap-2 font-mono text-lg">{[system.load1, system.load5, system.load15].map((load, index) => load !== undefined && <span key={index} className={loadTextClass(load, system.cpuCount, settings, 'text-zinc-200')}>{load.toFixed(2)}</span>)}</p>
              </div>
            )}
            <div className="rounded-md border border-line bg-raised/20 p-3">
              <p className="text-xs text-muted">Dernière mesure</p><p className="mt-1 text-sm text-zinc-200">{dateTime(system.checkedAt)}</p>
            </div>
          </section>
        )}

        {!noDisks && <section>
          <h3 className="mb-3 flex items-center gap-2 text-sm font-medium text-zinc-100"><HardDrive className="h-4 w-4 text-amber-300" />Volumes ({volumes.length})</h3>
          {settings && <p className="mb-3 text-xs text-muted">Warning {settings.diskWarningThreshold}% · alerte {settings.diskAlertThreshold}% · déclenchement immédiat{settings.diskRearmMinutes ? `, réactivation ${settings.diskRearmMinutes} min après la levée` : ''}</p>}
          {!volumes.length ? <p className="rounded-md border border-line p-4 text-sm text-muted">Aucune mesure de volume disponible.</p> : (
            <div className="grid gap-3 lg:grid-cols-2">
              {volumes.map((volume) => (
                <div key={`${volume.device}:${volume.mountpoint}`} className="rounded-md border border-line bg-raised/20 p-3">
                  <div className="mb-2 flex items-start justify-between gap-3">
                    <div className="min-w-0"><p className="truncate text-sm font-medium text-zinc-100" title={volume.mountpoint}>{volume.mountpoint}</p><p className="truncate font-mono text-[11px] text-muted" title={volume.device}>{volume.device} · {volume.fstype}</p></div>
                    <span className={`font-mono text-sm ${volume.percent >= (settings?.diskAlertThreshold ?? 90) ? 'text-red-300' : volume.percent >= (settings?.diskWarningThreshold ?? 75) ? 'text-amber-300' : 'text-zinc-200'}`}>{volume.percent.toFixed(1)}%</span>
                  </div>
                  <div className="relative h-2 overflow-hidden rounded-full bg-black/30">
                    <div className={`h-full ${volume.percent >= (settings?.diskAlertThreshold ?? 90) ? 'bg-red-400' : volume.percent >= (settings?.diskWarningThreshold ?? 75) ? 'bg-amber-400' : 'bg-emerald-400'}`} style={{ width: `${Math.min(100, volume.percent)}%` }} />
                    <span className="absolute inset-y-0 w-px bg-amber-200" style={{ left: `${settings?.diskWarningThreshold ?? 75}%` }} />
                    <span className="absolute inset-y-0 w-px bg-red-200" style={{ left: `${settings?.diskAlertThreshold ?? 90}%` }} />
                  </div>
                  <p className="mt-1 text-right text-[11px] text-muted">{formatBytes(volume.used)} utilisés / {formatBytes(volume.total)}</p>
                </div>
              ))}
            </div>
          )}
        </section>}

        {hasHealthRaid(raid) && <section>
          <h3 className="mb-3 flex items-center gap-2 text-sm font-medium text-zinc-100"><Layers className="h-4 w-4 text-sky-300" />RAID ({raidCount})</h3>
          <p className="mb-3 text-xs text-muted">Alerte : array dégradé ou arrêté, disque en échec ou émulé, disque de pool manquant, erreurs de parité, Ceph HEALTH_ERR, OSD down ou Ceph injoignable · warning : reconstruction ou resynchro en cours, incohérences après contrôle, erreurs de disque (à chaque nouvelle valeur), contrôle de parité interrompu, Ceph HEALTH_WARN, OSD out · le contrôle périodique n'alerte pas · déclenchement immédiat</p>
          <RaidArrays raid={raid} cluster={cluster} />
        </section>}

        {!virtualized && <section>
          <h3 className="mb-3 flex items-center gap-2 text-sm font-medium text-zinc-100"><Thermometer className="h-4 w-4 text-violet-300" />Disques SMART ({smartDisks.length})</h3>
          {smartSetup}
          {settings && <p className="mb-3 text-xs text-muted">Température : warning {settings.smartTemperatureWarningThreshold} °C / alerte {settings.smartTemperatureAlertThreshold} °C · usure NVMe : warning {settings.smartWearWarningThreshold}% / alerte {settings.smartWearAlertThreshold}% · {settings.smartSustainedMinutes ? `durée ${settings.smartSustainedMinutes} min` : 'déclenchement immédiat'}</p>}
          {!smartDisks.length ? <p className="rounded-md border border-line p-4 text-sm text-muted">Aucune mesure SMART disponible ou aucun disque configuré.</p> : (
            <div className={`grid gap-3 ${smartDisks.length > 1 ? 'lg:grid-cols-2' : ''}`}>
              {smartDisks.map((disk) => (
                <div key={disk.device} className="rounded-md border border-line bg-raised/20 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm text-zinc-100">{disk.device}</span>
                    {disk.model && <span className="text-xs text-muted">{disk.model}</span>}
                    {disk.healthy !== undefined && <Badge tone={disk.healthy ? 'ok' : 'bad'}>{disk.healthy ? 'Sain' : 'Échec SMART'}</Badge>}
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-muted">
                    {disk.temperatureC !== undefined && <span>Température <b className="text-zinc-200">{disk.temperatureC} °C</b></span>}
                    {disk.nvmeWearPercent !== undefined && <span>Usure NVMe <b className="text-zinc-200">{disk.nvmeWearPercent} %</b></span>}
                    {disk.reallocated !== undefined && <span>Secteurs réalloués <b className="text-zinc-200">{disk.reallocated}</b></span>}
                    {disk.serial && <span className="truncate" title={disk.serial}>Série <b className="font-mono text-zinc-200">{disk.serial}</b></span>}
                  </div>
                  {disk.error && <p className="mt-2 text-xs text-amber-300">{disk.error}</p>}
                </div>
              ))}
            </div>
          )}
        </section>}
      </div>
    </Modal>
  );
}
