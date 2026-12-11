import type { HaLine, HaLineMode, HaPublication, HaRoleMode } from './api';

export const HA_LINE_CHOICES: { id: HaLine; label: string; actions?: string }[] = [
  { id: 'apt', label: 'APT', actions: 'Rechercher les mises à jour, mettre à jour les paquets, « Tout vérifier »' },
  { id: 'docker', label: 'Docker', actions: 'Vérifier les images, mettre à jour chaque stack' },
  { id: 'backup', label: 'Sauvegardes' },
];

export const HA_MODE_CHOICES: { id: HaLineMode; label: string }[] = [
  { id: 'none', label: 'Rien' },
  { id: 'summary', label: 'Synthèse' },
  { id: 'hosts', label: 'Par hôte' },
];

// What a line publishes in each mode, under the table
export const HA_MODE_HINTS: Record<HaLine, Record<HaLineMode, string>> = {
  apt: {
    none: 'APT : aucune entité (les alertes restent publiées).',
    summary: 'APT : une entité « Mises à jour APT » (mise à jour disponible) sur Homelab Manager et chaque site, détail par hôte en attributs.',
    hosts: 'APT : un appareil par hôte qui a APT, avec un sous-composant APT (mises à jour, redémarrage requis, versions HAOS).',
  },
  docker: {
    none: 'Docker : aucune entité (les alertes restent publiées).',
    summary: 'Docker : une entité « Mises à jour Docker » (mise à jour disponible) sur Homelab Manager et chaque site, stacks à mettre à jour en attributs.',
    hosts: 'Docker : un appareil par hôte qui a des stacks gérées, avec un sous-composant par stack.',
  },
  backup: {
    none: 'Sauvegardes : aucune entité (les alertes restent publiées).',
    summary: 'Sauvegardes : une entité « Sauvegardes » (problème) sur Homelab Manager et chaque site, groupes en retard ou en échec en attributs.',
    hosts: 'Sauvegardes : un appareil par hôte sauvegardé, avec un sous-composant Sauvegardes (dernière sauvegarde, retards).',
  },
};

export const HA_OPTION_CHOICES: { id: keyof HaPublication['options']; label: string; hint: string }[] = [
  { id: 'ups', label: 'Onduleur', hint: 'Apporte ses hôtes : un sous-composant par onduleur NUT' },
  { id: 'sessions', label: 'Sessions Windows', hint: 'Apporte ses hôtes : utilisateurs connectés, session verrouillée…' },
  { id: 'diagnostics', label: 'Diagnostics', hint: 'Sur les hôtes publiés : système, noyau, IP, dernière vue, alertes des sous-composants' },
  { id: 'agentUpdate', label: 'Mettre à jour l’agent', hint: 'Sur les hôtes publiés : entité de mise à jour de l’agent (action)' },
];

export const HA_ROLE_CHOICES: { id: HaRoleMode; label: string }[] = [
  { id: 'alerts', label: 'Alertes' },
  { id: 'devices', label: 'Appareils' },
];

// Whether Home Assistant can run something (the warning on the broker)
export const hasActions = (p: HaPublication) => p.actions.apt || p.actions.docker || p.options.agentUpdate;

// A line changed: its actions go with its devices
export function withLine(p: HaPublication, line: HaLine, mode: HaLineMode): HaPublication {
  const lines = { ...p.lines, [line]: mode };
  return { ...p, lines, actions: { apt: lines.apt === 'hosts' && p.actions.apt, docker: lines.docker === 'hosts' && p.actions.docker } };
}

// the screen of a home-assistant role (homelab#361)
export const haQueryKey = (id: string) => ['settings', 'homeassistant', id] as const;
