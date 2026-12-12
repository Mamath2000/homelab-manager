import { useState, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import type { HaLine, HaPreview, HaPublication, HaRolePublication, HomeAssistantSettings } from '../lib/api';
import { HA_LINE_CHOICES, HA_MODE_CHOICES, HA_MODE_HINTS, HA_OPTION_CHOICES, HA_ROLE_CHOICES, hasActions, withLine } from '../lib/haPublication';
import { Button, Checkbox, Segmented } from './ui';

function Check({ checked, onChange, label, hint }: { checked: boolean; onChange: (on: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-emerald-500" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-zinc-200">{label}</span>
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </span>
    </label>
  );
}

function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

const Count = ({ label, block, strong }: { label: string; block: { devices: number; entities: number }; strong?: boolean }) => (
  <div className="flex items-baseline justify-between gap-4 text-xs">
    <span className={strong ? 'font-medium text-zinc-200' : 'text-muted'}>{label}</span>
    <span className={strong ? 'text-zinc-100' : 'text-zinc-300'}>{block.devices} appareil(s) · {block.entities} entité(s)</span>
  </div>
);

// The roles of the hub added to the publication, one by one.
function HubRolesBlock({ publication: p, onChange, hubRoles }: { publication: HaPublication; onChange: (p: HaPublication) => void; hubRoles: HomeAssistantSettings['hubRoles'] }) {
  const [adding, setAdding] = useState(false);
  const free = hubRoles.filter((r) => !p.roles.some((x) => x.id === r.id));
  const set = (id: string, change: Partial<HaRolePublication>) => onChange({ ...p, roles: p.roles.map((x) => (x.id === id ? { ...x, ...change } : x)) });
  return (
    <Section
      title="Rôles du hub"
      actions={<Button size="sm" variant="ghost" icon={Plus} disabled={!free.length} title={free.length ? undefined : 'Aucun autre rôle dans ce périmètre'} onClick={() => setAdding(!adding)}>Ajouter</Button>}
    >
      {adding && free.length > 0 && (
        <select
          className="input"
          aria-label="Rôle à ajouter"
          value=""
          onChange={(ev) => {
            if (!ev.target.value) return;
            const mode = free.find((r) => r.id === ev.target.value)?.type === 'info' ? 'info' : 'devices';
            onChange({ ...p, roles: [...p.roles, { id: ev.target.value, mode, sensors: false }] });
            setAdding(false);
          }}
        >
          <option value="">Choisir un rôle…</option>
          {free.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      )}
      {!p.roles.length && <p className="text-xs text-muted">Aucun rôle publié.</p>}
      {p.roles.map((x) => {
        const role = hubRoles.find((r) => r.id === x.id);
        const name = role?.name ?? `Rôle ${x.id} (supprimé ou hors périmètre)`;
        return (
          <div key={x.id} className="space-y-2 rounded-md border border-line px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm text-zinc-200">{name}</span>
              {x.mode !== 'info' && <Segmented label={name} options={HA_ROLE_CHOICES} value={x.mode} onChange={(mode) => set(x.id, { mode, sensors: mode === 'devices' && x.sensors })} />}
              <Button size="sm" variant="ghost" icon={X} title="Retirer ce rôle" onClick={() => onChange({ ...p, roles: p.roles.filter((r) => r.id !== x.id) })} />
            </div>
            {x.mode === 'devices' && role?.type === 'omada' && <Check label="Capteurs CPU / mémoire" checked={x.sensors} onChange={(sensors) => set(x.id, { sensors })} />}
            <p className="text-xs text-muted">
              {x.mode === 'info' ? 'Connexion et informations du rôle, sur Homelab Manager ou son site.' : x.mode === 'alerts' ? 'Connexion, Alertes et Problème du rôle, sur Homelab Manager ou son site.' : 'Connexion du rôle et un appareil par appareil qu’il voit ; les alertes ne concernent que ceux enregistrés comme équipements.'}
            </p>
          </div>
        );
      })}
    </Section>
  );
}

// What a home-assistant role publishes (homelab#448), on one screen: general, a mode per line, options; the roles of the
// hub, the preview and the warning about the actions on the right. groupBySite null: a role of a site, no grouping.
export function HaPublicationEditor({ publication: p, onChange, preview, hubRoles, siteName, topic, anonymous, groupBySite, onGroupBySite }: {
  publication: HaPublication;
  onChange: (p: HaPublication) => void;
  preview?: HaPreview;
  hubRoles: HomeAssistantSettings['hubRoles'];
  siteName: string | null;
  topic: string;
  anonymous: boolean;
  groupBySite: boolean | null;
  onGroupBySite: (on: boolean) => void;
}) {
  // the line whose modes are explained under the table: the last one changed
  const [explained, setExplained] = useState<HaLine>('apt');
  const actions = hasActions(p);

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="space-y-6">
        <p className="text-xs text-muted">
          Ce qui est créé dans ce Home Assistant, pour {siteName ? <>le site <b className="text-zinc-300">{siteName}</b></> : 'tout le homelab'}. Les alertes couvrent toujours
          tout le périmètre, même ce qui n’est pas publié.
        </p>

        <Section title="Général">
          <p className="text-sm text-zinc-200">Alertes et problème <span className="text-xs text-muted">— toujours publiés</span></p>
          <Check label="Top 5 CPU / mémoire / disque" checked={p.tops} onChange={(tops) => onChange({ ...p, tops })} />
          {groupBySite !== null && (
            <Check
              label="Répartition par site"
              hint="Un appareil par site entre Homelab Manager et ses hôtes : alertes et synthèses de ses hôtes"
              checked={groupBySite}
              onChange={onGroupBySite}
            />
          )}
        </Section>

        <Section title="Hôtes">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="pb-2 font-normal" />
                <th className="pb-2 font-normal" />
                <th className="pb-2 pl-4 font-normal">Actions</th>
              </tr>
            </thead>
            <tbody>
              {HA_LINE_CHOICES.map((l) => {
                const byHost = p.lines[l.id] === 'hosts';
                return (
                  <tr key={l.id}>
                    <td className="py-1.5 pr-4 text-zinc-200">{l.label}</td>
                    <td className="py-1.5">
                      <Segmented
                        label={l.label}
                        options={HA_MODE_CHOICES}
                        value={p.lines[l.id]}
                        onChange={(mode) => { setExplained(l.id); onChange(withLine(p, l.id, mode)); }}
                      />
                    </td>
                    <td className="py-1.5 pl-4">
                      {l.id === 'apt' || l.id === 'docker' ? (
                        <span title={byHost ? l.actions : 'Seulement en « Par hôte »'} className={byHost ? '' : 'pointer-events-none opacity-40'}>
                          <Checkbox label={`Actions ${l.label}`} checked={p.actions[l.id]} onChange={(on) => onChange({ ...p, actions: { ...p.actions, [l.id]: on } })} />
                        </span>
                      ) : (
                        <span className="text-xs text-muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="text-xs text-muted">{HA_MODE_HINTS[explained][p.lines[explained]]}</p>
        </Section>

        <Section title="Options">
          {HA_OPTION_CHOICES.map((o) => (
            <Check key={o.id} label={o.label} hint={o.hint} checked={p.options[o.id]} onChange={(on) => onChange({ ...p, options: { ...p.options, [o.id]: on } })} />
          ))}
        </Section>
      </div>

      <div className="space-y-6">
        <HubRolesBlock publication={p} onChange={onChange} hubRoles={hubRoles} />

        {preview && (
          <Section title="Aperçu">
            <div className="space-y-1.5 rounded-md border border-line bg-raised/40 px-4 py-3">
              <Count label="Général" block={preview.blocks.general} />
              <Count label="Hôtes" block={preview.blocks.hosts} />
              <Count label="Rôles" block={preview.blocks.roles} />
              <div className="border-t border-line pt-1.5">
                <Count label="Total" block={preview} strong />
              </div>
              {preview.actions > 0 && <p className="text-right text-xs text-muted">dont {preview.actions} action(s)</p>}
            </div>
          </Section>
        )}

        {actions && (anonymous ? (
          <p className="rounded-md border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-300">
            <b>Le broker accepte les connexions anonymes</b> : n’importe qui sur le réseau peut lancer les mises à jour publiées en actions. Désactiver l’accès anonyme du broker
            (<code>allow_anonymous false</code>) ou retirer les actions.
          </p>
        ) : (
          <p className="rounded-md border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs text-amber-300">
            Actions publiées : tout client autorisé à écrire sur <code>{topic}/+/+/set</code> peut lancer ces mises à jour, sans compte sur le hub. Seules les mises à jour sont
            exposées, jamais un redémarrage ni un arrêt. Réserver l’écriture sur ces topics au compte de Home Assistant (ACL du broker, voir la documentation).
          </p>
        ))}
      </div>
    </div>
  );
}
