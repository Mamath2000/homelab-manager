import type { Host } from './api';

// Pending apt updates of the fleet, package by package: the rows of the matrix of the Updates page.
export interface UpdateRow {
  name: string;
  security: boolean;
  reboot: boolean;
  candidates: string[];
  // hosts on which the package is outdated
  hosts: Host[];
}

// A cell of the matrix = one package on one host.
export const cellKey = (pkg: string, hostId: string) => `${hostId}|${pkg}`;

export function updateRows(hosts: Host[]): UpdateRow[] {
  const map = new Map<string, UpdateRow>();
  for (const h of hosts) {
    for (const p of h.apt?.upgradable ?? []) {
      const r = map.get(p.name) ?? { name: p.name, security: false, reboot: false, candidates: [], hosts: [] };
      r.security ||= p.security;
      r.reboot ||= !!p.reboot;
      if (!r.candidates.includes(p.candidate)) r.candidates.push(p.candidate);
      r.hosts.push(h);
      map.set(p.name, r);
    }
  }
  return [...map.values()].sort((a, b) => Number(b.security) - Number(a.security) || b.hosts.length - a.hosts.length || a.name.localeCompare(b.name));
}

// Hosts with something to update, the most loaded first.
export function updateHosts(rows: UpdateRow[]): { host: Host; total: number; security: number; reboot: boolean }[] {
  const map = new Map<string, { host: Host; total: number; security: number; reboot: boolean }>();
  for (const r of rows) {
    for (const h of r.hosts) {
      const e = map.get(h.id) ?? { host: h, total: 0, security: 0, reboot: false };
      e.total++;
      if (r.security) e.security++;
      e.reboot ||= r.reboot;
      map.set(h.id, e);
    }
  }
  return [...map.values()].sort((a, b) => b.security - a.security || b.total - a.total || a.host.name.localeCompare(b.host.name));
}

// Selection grouped by host: what each job receives.
export function selectionByHost(sel: Set<string>, rows: UpdateRow[], securityOnly = false): { host: Host; packages: string[] }[] {
  const out = new Map<string, { host: Host; packages: string[] }>();
  for (const r of rows) {
    if (securityOnly && !r.security) continue;
    for (const h of r.hosts) {
      if (!h.online || !sel.has(cellKey(r.name, h.id))) continue;
      const e = out.get(h.id) ?? { host: h, packages: [] };
      e.packages.push(r.name);
      out.set(h.id, e);
    }
  }
  return [...out.values()].sort((a, b) => a.host.name.localeCompare(b.host.name));
}

// --- publication in waves (homelab#450) --------------------------------------------------------------------------------

// "vague de 17:00", "vague de demain 08:00"; null: published as they come
export function waveLabel(nextWave: number | null, now = Date.now()) {
  if (nextWave === null) return null;
  const d = new Date(nextWave);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return new Date(now).toDateString() === d.toDateString() ? `vague de ${hm}` : `vague de demain ${hm}`;
}

// Hint of an upgrade that installs what waits for the next wave too. kind: packages (APT) or images (Docker).
export function alsoPendingHint(names: string[], kind: 'apt' | 'docker') {
  if (!names.length) return null;
  const what = kind === 'apt' ? `${names.length} paquet(s)` : `${names.length} image(s)`;
  return `Installe aussi ${what} en attente de publication : ${names.join(', ')}`;
}

// Pending packages an APT upgrade of the host installs too: a full upgrade (no package picked) takes them all.
export function aptAlsoPending(host: Pick<Host, 'pending'>, packages: string[] = []) {
  return packages.length ? [] : (host.pending?.apt ?? []).map((p) => p.name);
}

// Pending images a Docker update of the stack (or one service) pulls too.
export function dockerAlsoPending(host: Pick<Host, 'pending' | 'docker'>, stack: string, service?: string) {
  const st = host.docker?.stacks.find((s) => s.name === stack);
  if (!st) return [];
  const refs = new Set(st.services.filter((s) => !service || s.name === service).map((s) => s.image));
  return (host.pending?.docker ?? []).filter((p) => refs.has(p.ref)).map((p) => p.ref);
}
