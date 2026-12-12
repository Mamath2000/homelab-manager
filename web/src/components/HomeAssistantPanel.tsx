import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Home, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { api, type HaPublication, type HomeAssistantInput, type HomeAssistantSettings, type MqttHubRole } from '../lib/api';
import { haQueryKey } from '../lib/haPublication';
import { timeAgo } from '../lib/format';
import type { Tone } from '../lib/status';
import { useRoles, useSites } from '../lib/queries';
import { useToast } from '../lib/toast';
import { HaPublicationEditor } from './HaPublicationEditor';
import { SettingsFormActions } from './SettingsForm';
import { useSettingsDraft } from './settingsDraft';
import { Badge, Button, Panel, Spinner, StatusDot } from './ui';

const stateMeta: Record<HomeAssistantSettings['status']['state'], { label: string; tone: Tone }> = {
  disabled: { label: 'Arrêtée', tone: 'neutral' },
  connecting: { label: 'Connexion au broker…', tone: 'info' },
  connected: { label: 'Connectée au broker', tone: 'ok' },
  error: { label: 'Erreur', tone: 'bad' },
};

// The role saved as it is, with what is edited replaced.
const inputOf = (s: HomeAssistantSettings): HomeAssistantInput => ({
  name: s.name,
  brokerId: s.brokerId,
  mode: s.mode,
  ...(s.siteId ? { siteId: s.siteId } : {}),
  topic: s.topic,
  discoveryPrefix: s.discoveryPrefix,
  publicUrl: s.publicUrl,
  publication: s.publication,
  groupBySite: s.groupBySite,
});

// What a home-assistant role publishes over MQTT discovery (homelab#361): its link at the top (broker, scope, prefixes;
// the pencil opens the window of the role, onEdit), what is published below (homelab#448).
// onLeave: in a window, closes it (else the save and cancel buttons go back to the page before).
export function HomeAssistantPanel({ roleId, onLeave, onEdit, onRemove }: { roleId: string; onLeave?: () => void; onEdit?: () => void; onRemove?: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  // poll while the window is open to follow the connection state
  const { data } = useQuery({ queryKey: haQueryKey(roleId), queryFn: () => api.homeAssistant(roleId), refetchInterval: 5000 });
  const { data: roles } = useRoles();
  const { data: sites = [] } = useSites();
  const broker = roles?.find((r): r is MqttHubRole => r.type === 'mqtt-broker' && r.id === data?.brokerId);
  // publication being edited, server value until then
  const [draft, setDraft] = useState<HaPublication | null>(null);
  const [groupDraft, setGroupDraft] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<'save' | 'apply' | 'republish' | null>(null);

  const publication = draft ?? data?.publication;
  const full = data?.mode !== 'site';
  const groupBySite = full && (groupDraft ?? data?.groupBySite ?? false);
  // what the publication being edited would create
  const { data: preview } = useQuery({
    queryKey: [...haQueryKey(roleId), 'preview', JSON.stringify([publication, groupBySite])],
    queryFn: () => api.previewHomeAssistant(roleId, { publication, groupBySite }),
    enabled: !!data,
    placeholderData: (prev) => prev,
  });

  const save = async (as: 'save' | 'apply' = 'save') => {
    if (!data || !publication) return false;
    setBusy(as);
    try {
      const next = await api.saveHomeAssistant(roleId, { ...inputOf(data), publication, groupBySite });
      qc.setQueryData(haQueryKey(roleId), next);
      setDraft(null);
      setGroupDraft(null);
      toast.success('Publication enregistrée');
      return true;
    } catch (err) {
      toast.error((err as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  };
  const leave = () => onLeave?.();
  const saveAndLeave = async () => {
    if (await save()) leave();
  };
  const discard = () => { setDraft(null); setGroupDraft(null); };
  const dirty = !!data && (JSON.stringify(publication) !== JSON.stringify(data.publication) || groupBySite !== (full && data.groupBySite));
  useSettingsDraft(dirty, save, discard);
  if (!data || !publication) return <Panel title="Home Assistant" icon={Home}><Spinner /></Panel>;

  const republish = async () => {
    setBusy('republish');
    try {
      await api.republishHomeAssistant(roleId);
      toast.success('Découverte et états republiés');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const st = data.status;
  const siteName = data.siteId ? sites.find((s) => s.id === data.siteId)?.name ?? data.siteId : null;

  return (
    <Panel
      title="Home Assistant (MQTT)"
      icon={Home}
      actions={
        <Button
          size="sm"
          icon={RefreshCw}
          loading={busy === 'republish'}
          disabled={!!busy}
          title={`Supprime tout ce que le hub a publié dans la découverte (${data.discoveryPrefix}/device/homelab/#), puis renvoie configurations et états${dirty ? ' (selon la publication enregistrée)' : ''}`}
          onClick={() => void republish()}
        >
          Republier la découverte
        </Button>
      }
    >
      <div className="mb-6 flex items-center gap-3 rounded-md border border-line bg-raised/40 px-4 py-3 text-sm">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StatusDot tone={stateMeta[st.state].tone} pulse={st.state === 'connecting'} />
            <span className="font-medium text-zinc-100">{stateMeta[st.state].label}</span>
            {broker ? (
              <>
                <span className="text-zinc-200">{broker.name}</span>
                <span className="font-mono text-xs text-zinc-300">{broker.url || 'adresse inconnue'}</span>
                <span className="text-xs text-muted">{broker.config.username ? `compte ${broker.config.username}` : 'anonyme'}</span>
                {broker.anonymous && <Badge tone="bad">connexions anonymes acceptées</Badge>}
              </>
            ) : (
              <span className="text-xs text-amber-300">broker {data.brokerId} introuvable</span>
            )}
            <Badge tone="info">{siteName ? `Site ${siteName}` : 'Tout le homelab'}</Badge>
          </div>
          <p className="text-xs text-muted">
            Découverte <code>{data.discoveryPrefix}/…</code> · états <code>{data.topic}/…</code>
            {st.state === 'connected' && <> · {st.devices} appareil(s) publié(s){st.lastPublishAt && `, dernière publication ${timeAgo(st.lastPublishAt)}`}</>}
          </p>
          {st.error && <p className="text-xs text-red-300">{st.error}</p>}
        </div>
        {onEdit && <Button size="sm" variant="ghost" icon={Pencil} title="Modifier le rôle (broker, périmètre, topics)" onClick={onEdit} />}
        {onRemove && <Button size="sm" variant="ghost" icon={Trash2} title="Supprimer le rôle" onClick={onRemove} />}
      </div>

      <HaPublicationEditor
        publication={publication}
        onChange={setDraft}
        preview={preview}
        hubRoles={data.hubRoles}
        siteName={siteName}
        topic={data.topic}
        anonymous={!!broker?.anonymous}
        groupBySite={full ? groupBySite : null}
        onGroupBySite={setGroupDraft}
      />

      <SettingsFormActions dirty={dirty} saving={busy === 'save'} onSave={() => void saveAndLeave()} onApply={() => void save('apply')} applying={busy === 'apply'} onCancel={() => { discard(); leave(); }} />
    </Panel>
  );
}
