import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from '@simplewebauthn/browser';
export interface Package {
  name: string;
  current: string;
  candidate: string;
  repo: string;
  security: boolean;
  reboot?: boolean;
}

export interface AptReport {
  checkedAt: number;
  listsUpdatedAt: number;
  upgradable: Package[];
  held: string[];
  rebootRequired: boolean;
  rebootPkgs: string[];
  autoremovable?: string[];
  // retained by the regular upgrade / removed by a full-upgrade (agents with apt_full_upgrade)
  keptBack?: string[];
  fullUpgradeRemoves?: string[];
  // automatic security updates (agent capability apt_auto): real state on the host, whoever configured it
  auto?: { package: boolean; enabled: boolean; managed: boolean };
  // installed by unattended-upgrade over the last 30 days, newest first (from: absent for a new package)
  autoInstalled?: { name: string; from?: string; to: string; at: number }[];
}

export interface HostInfo {
  hostname: string;
  osId: string;
  osName: string;
  kernel: string;
  arch: string;
  uptime: number;
  ips: string[] | null;
  virt: string;
  macs?: string[] | null;
}

export interface HealthSystem {
  checkedAt: number;
  cpuPercent: number;
  memPercent: number;
  memUsed: number;
  memTotal: number;
  load1?: number;
  load5?: number;
  load15?: number;
  cpuCount?: number;
}

export interface HealthVolume {
  device: string;
  mountpoint: string;
  fstype: string;
  used: number;
  total: number;
  percent: number;
  // whole disks under the volume (/dev/sda for /dev/sda1, members of an md or LVM volume); absent: unknown
  disks?: string[];
}

export function visibleHealthVolumes(volumes: HealthVolume[]): HealthVolume[] {
  // same exclusions as the agent, for what older agents still report
  return volumes.filter((v) => v.mountpoint !== '/boot/efi' && !/^\/var\/lib\/(docker|containerd)(\/|$)/.test(v.mountpoint));
}

// Colour of a Unix load average: load / CPU count against the load thresholds. Neutral without cpuCount (older agent) or settings.
export function loadTextClass(load: number, cpuCount: number | undefined, settings: Pick<HealthSettings, 'loadWarningThreshold' | 'loadAlertThreshold'> | undefined, neutral = 'text-zinc-300'): string {
  if (!cpuCount || !settings) return neutral;
  const ratio = load / cpuCount;
  return ratio >= settings.loadAlertThreshold ? 'text-red-400' : ratio >= settings.loadWarningThreshold ? 'text-amber-300' : neutral;
}

// A physical disk smartctl can read on the host (agent smart_scan).
export interface SmartCandidate {
  device: string;
  model?: string;
  protocol?: string;
  sizeBytes?: number;
}

// An LVM volume group and the whole disks of its physical volumes (agent 1.3.2+)
export interface HealthVolumeGroup {
  name: string;
  disks: string[];
}

export interface HealthDisks {
  checkedAt: number;
  volumes: HealthVolume[];
  volumeGroups?: HealthVolumeGroup[];
}

export interface HealthSmartDisk {
  device: string;
  model?: string;
  serial?: string;
  healthy?: boolean;
  temperatureC?: number;
  reallocated?: number;
  nvmeWearPercent?: number;
  standby?: boolean;
  error?: string;
  sizeBytes?: number;
  protocol?: string; // ATA, NVMe, SCSI
  rotationRate?: number; // 0: solid state
  powerOnHours?: number;
}

export interface HealthSmart {
  checkedAt: number;
  disks: HealthSmartDisk[];
}

export interface HealthRaidMember {
  device: string;
  state: string;
  slot?: number;
  errors: number;
}

// Linux software RAID (mdadm) array
export interface HealthRaidArray {
  name: string;
  level: string;
  state: string;
  raidDisks: number;
  degraded: number;
  syncAction: string;
  syncPercent?: number;
  mismatchCount: number;
  members: HealthRaidMember[];
}

// Unraid array slot or pool device
export interface HealthUnraidDisk {
  name: string;
  type: string;
  device?: string;
  status: string;
  errors: number;
  fsErrors?: number;
}

export interface HealthUnraidPool {
  name: string;
  fsType: string;
  profile?: string;
  devices: number;
  devicesExpected: number;
  health?: string;
  disks: HealthUnraidDisk[];
}

export interface HealthUnraid {
  state: string;
  syncAction?: string;
  syncPercent?: number;
  lastCheck?: { startedAt: number; finishedAt?: number; errors: number; exit: number };
  disks: HealthUnraidDisk[];
  pools: HealthUnraidPool[];
}

// Ceph cluster as a node sees it, with the OSDs it hosts
export interface HealthCeph {
  fsid?: string;
  status?: string;
  error?: string;
  checks: { code: string; severity: string; message: string; detail: string[]; muted: boolean }[];
  osdsTotal: number;
  osdsUp: number;
  osdsIn: number;
  pgs: number;
  pgsClean: number;
  usedBytes: number;
  totalBytes: number;
  osds: { id: number; name: string; up: boolean; in: boolean; devices?: string[] }[];
}

export interface HealthRaid {
  checkedAt: number;
  arrays: HealthRaidArray[];
  unraid?: HealthUnraid;
  ceph?: HealthCeph;
}

export const hasHealthRaid = (r: HealthRaid | undefined): r is HealthRaid => !!r && (r.arrays.length > 0 || !!r.unraid || !!r.ceph);

export interface HealthSnapshot {
  system?: HealthSystem;
  disks?: HealthDisks;
  smart?: HealthSmart;
  raid?: HealthRaid;
  alerts?: { key: string; label: string; level: 'warn' | 'alert'; reason: string; silenced?: boolean }[];
}

export interface HealthSettings {
  systemIntervalSeconds: number;
  diskIntervalSeconds: number;
  smartIntervalSeconds: number;
  retentionHours: number;
  cpuWarningThreshold: number;
  cpuAlertThreshold: number;
  memoryWarningThreshold: number;
  memoryAlertThreshold: number;
  diskWarningThreshold: number;
  diskAlertThreshold: number;
  smartTemperatureWarningThreshold: number;
  smartTemperatureAlertThreshold: number;
  smartWearWarningThreshold: number;
  smartWearAlertThreshold: number;
  systemSustainedMinutes: number;
  smartSustainedMinutes: number;
  loadWarningThreshold: number;
  loadAlertThreshold: number;
  loadSustainedMinutes: number;
  diskRearmMinutes: number;
}

// Per-host overrides (only the fields that differ from the global settings) and the settings they give.
export type HealthEnabledKey = 'cpuEnabled' | 'memoryEnabled' | 'loadEnabled' | 'diskEnabled' | 'smartTemperatureEnabled' | 'smartWearEnabled';
export type HealthEnabled = Record<HealthEnabledKey, boolean>;
export type HealthEffectiveSettings = HealthSettings & HealthEnabled;
export type HealthOverrides = Partial<Omit<HealthSettings, 'systemIntervalSeconds' | 'diskIntervalSeconds' | 'smartIntervalSeconds' | 'retentionHours'> & HealthEnabled>;
export interface HealthOverridesResponse { overrides: HealthOverrides; effective: HealthEffectiveSettings }

// GET /api/disks: what the Disks page needs beyond the hosts.
export interface DiskThresholds {
  diskWarning: number;
  diskAlert: number;
  temperatureWarning: number;
  temperatureAlert: number;
  wearWarning: number;
  wearAlert: number;
}
export interface PveStorageUsage {
  storage: string;
  node: string | null; // null: shared by the nodes
  type: string; // rbd, lvmthin, zfspool, dir…
  used: number;
  total: number;
  path?: string; // dir: its directory, under a volume of the node
  vgname?: string; // lvm, lvmthin: its volume group, on disks of the node
}
export interface PveGuestDisk {
  key: string; // scsi0, rootfs, mp0…
  storage: string;
  volume: string;
  sizeBytes?: number;
  mountpoint?: string; // lxc: where the CT mounts it (/ for rootfs, mp= of a mount point)
}
export interface DisksInventory {
  thresholds: Record<string, DiskThresholds>;
  clusters: { id: string; name: string; nodes: string[]; polledAt: string | null; storages: PveStorageUsage[] }[];
  guests: { cluster: string; vmid: number; type: 'lxc' | 'qemu'; node: string; name: string; status: string; hostId: string | null; disks: PveGuestDisk[]; diskUsed: number | null }[];
}

export interface HealthOverviewHost {
  id: string;
  name: string;
  online: boolean;
  supported: boolean;
  virtualized: boolean;
  noDisks: boolean;
  health: HealthSnapshot | null;
  // thresholds of this host (global + its overrides)
  settings: HealthEffectiveSettings;
  customized: boolean;
  samples: { sampledAt: string; report: HealthSystem }[];
}

// UPS reported by the agent (NUT); numbers are absent when the UPS does not report them.
export interface UpsReport {
  checkedAt: number;
  name: string;
  model: string;
  driver: string;
  status: string; // ups.status flags: OL OB LB RB CHRG DISCHRG ALARM...
  charge?: number; // %
  chargeWarning?: number;
  chargeLow?: number;
  runtime?: number; // seconds
  runtimeLow?: number;
  load?: number; // %
  inputVoltage?: number;
  inputNominal?: number;
  batteryVoltage?: number;
  batteryNominal?: number;
  testResult?: string;
  beeper?: string;
  mfrDate?: string;
}

export interface AptSummary {
  upgradable: number;
  security: number;
  held: number;
  rebootRequired: boolean;
  rebootPending?: number;
  autoremovable?: number | null;
}

// Docker compose stacks (agent report + update state computed by the hub)
export interface DockerContainer {
  id: string;
  name: string;
  state: string; // running, exited, restarting, paused, created, dead
  status: string;
  health?: string; // healthy, unhealthy, starting
  imageId: string;
  // created with the log settings of the collector (only while it is set up on the host)
  logFollowed?: boolean;
}

// available: newer image on the registry; recreate: pulled, container not redeployed yet;
// unknown: never checked or not checkable (local build, private registry...)
export type ImageUpdate = 'available' | 'recreate' | 'uptodate' | 'local' | 'unknown';
export type StackStatus = 'running' | 'partial' | 'stopped' | 'down';

export interface DockerService {
  name: string;
  image: string;
  containers: DockerContainer[];
  // container outside the compose file (created by another container): logs only, no action
  external?: boolean;
  update: ImageUpdate;
  localDigest: string | null;
  remoteDigest: string | null;
  checkError: string | null;
}

export interface DockerStack {
  name: string;
  // false: managed elsewhere and read-only; state and problems are suppressed, image updates are informational
  managed: boolean;
  workingDir: string;
  configFiles: string[];
  envFiles: string[];
  status: StackStatus;
  services: DockerService[];
  running: number;
  total: number;
  update: ImageUpdate;
  updates: number;
  problems: string[];
  // journals of the containers, while the collector is set up on the host (homelab#346): followed, every container
  // sends; recreate, a container created before sends nothing until recreated; null: not set up, or no container
  logs: 'followed' | 'recreate' | 'ignored' | null;
}

// The collector of the journals of the containers as the agent found it (homelab#346)
export interface LogCollectState {
  address: string;
  port: number;
  daemon: 'ok' | 'drift';
  daemonDetail?: string;
  collector: 'running' | 'stopped' | 'absent';
  unreachable?: string;
}

export interface DockerView {
  engine: string;
  compose: string;
  checkedAt: number;
  updatesCheckedAt: number | null;
  stacks: DockerStack[];
  // available: the agent can set the collector up; enabled: turned on (to the log server of the host); state: as found
  logs: { available: boolean; enabled: boolean; state: LogCollectState | null };
}

export interface DockerSummary {
  stacks: number;
  running: number;
  partial: number;
  stopped: number;
  down: number;
  updates: number;
  problems: number;
  unmanaged: number;
}

export interface ComposeFile {
  path: string;
  content: string;
  masked?: boolean;
}

export type AccessNetwork = 'lan' | 'tailscale';

export interface Host {
  id: string;
  name: string;
  // site of the settings (null: none) and tags of the catalog, by id
  siteId: string | null;
  tags: string[];
  createdAt: string;
  enrolledAt: string | null;
  lastSeenAt: string | null;
  online: boolean;
  // not connected permanently: offline is its normal state
  roaming: boolean;
  // offline connectivity is critical for this host
  critical: boolean;
  // automatic security updates chosen in its options (applied by the agent)
  autoSecurityUpdates: boolean;
  // network the agent reaches the hub and the PBS through, fixed at creation
  accessNetwork: AccessNetwork;
  agentVersion: string | null;
  // cert: TLS client certificate; legacy: plain-text token of the first versions, reinstall needed;
  // none: not enrolled yet, or revoked
  agentAuth: 'cert' | 'legacy' | 'none';
  certIssuedAt: string | null;
  // end of validity of the client certificate (renewed automatically by agents with cert_renew)
  certNotAfter: string | null;
  enrollIp: string | null;
  // pending install command (single-use code), null once used or expired
  enrollExpiresAt: string | null;
  capabilities: string[];
  recentlyInstalled: { name: string; from: string; to: string; at: number; rebootRequired: boolean }[];
  // null: unknown (never connected, or no binary for its architecture)
  agentOutdated: boolean | null;
  // newer than the agent of this hub, or refuses it (below its version floor): no update offered
  agentAhead: boolean;
  // version floor of the updates of a release agent (anti-rollback); null: development agent, or older
  agentMinVersion: string | null;
  latestAgentVersion: string | null;
  info: HostInfo | null;
  apt: AptReport | null;
  aptSummary: AptSummary | null;
  // waiting for the next wave (homelab#450): shown in the detail of the host only; nextWave null: published as they come
  pending: {
    apt: { name: string; current: string; candidate: string; seenAt: number }[];
    docker: { ref: string; seenAt: number }[];
    nextWave: number | null;
  };
  docker: DockerView | null;
  dockerSummary: DockerSummary | null;
  // UPS monitored by NUT on the host, null: none
  ups: UpsReport | null;
  health: HealthSnapshot | null;
  smartDevices: string[];
  // standardisation: values of this host that differ from the standard, last conformity check
  setupOverrides: SetupOverrides;
  setup: SetupState | null;
  // Proxmox VE guest this host is (one of its MAC addresses), null: none or not a single one
  pve: HostPveLink | null;
  // link set aside when it broke (guest gone from the inventory, cluster removed): restored or forgotten by hand
  pveLost: HostPveLost | null;
  // snapshot of a PBS mounted here (hub/src/pbsMount.ts); null: none
  pbsMount: PbsMount | null;
  // roles declared on this host, and the services its agent found (null: never reported)
  roles: HubRole[];
  roleCandidates: RoleCandidate[] | null;
  // its journals as the log servers last saw them: the server, the last one received, the errors over a day (null: none)
  logs: { roleId: string; lastAt: number; errors: number } | null;
  // OS of the agent (windows: presence, info and sessions only)
  osFamily: 'linux' | 'windows';
  // Windows: path of the backup CLI set in the options (checked by the agent: capability backup:cli)
  backupClientPath: string | null;
  // Windows: user sessions, last report of the agent (null: none yet)
  sessions: SessionReport | null;
  sessionSummary: { users: string[]; loggedIn: boolean; locked: boolean; interactive: boolean; changedAt: number | null } | null;
}

export interface HostSession {
  id: number;
  user: string;
  domain?: string;
  station?: string; // Console, RDP-Tcp#0...
  state: 'active' | 'locked' | 'disconnected';
  logonAt?: number; // unix ms
  stateAt?: number; // unix ms, last change of state (logon, lock, unlock, disconnection)
  interactive?: boolean; // input within the last minute
  idleSec?: number; // seconds since the last input, at the time of the report
}

export interface SessionReport {
  checkedAt: number; // unix ms
  sessions: HostSession[];
}

export interface HostPveLink {
  cluster: string;
  vmid: number;
  type: 'lxc' | 'qemu';
  node: string;
  name: string;
  covered: boolean; // part of an enabled backup job
}

export interface HostPveLost {
  link: HostPveLink;
  at: string;
  // guest of the inventory the host matches now (the same one: restore; another one: link to it)
  candidate: HostPveLink | null;
}

// options of the standardisation (see hub/src/types.ts)
export const SETUP_OPTIONS = [
  'packages',
  'ssh_password',
  'log_forward',
  'root_keys',
  'root_aliases',
  'root_prompt',
  'root_motd',
  'user',
  'user_keys',
  'user_aliases',
  'user_prompt',
  'user_motd',
] as const;
export type SetupOption = (typeof SETUP_OPTIONS)[number];
export type PromptStyle = 'none' | 'classic' | 'starship';
export type MotdStyle = 'none' | 'homelab' | 'fastfetch';

export interface SetupValues {
  packages: string[];
  ssh_password: boolean;
  // log server role the journals are sent to; "": no forwarding
  log_forward: { role: string };
  root_keys: string[];
  root_aliases: string;
  root_prompt: PromptStyle;
  root_motd: MotdStyle;
  user: { name: string; sudoNoPassword: boolean };
  user_keys: string[];
  user_aliases: string;
  user_prompt: PromptStyle;
  user_motd: MotdStyle;
}
export const LIST_OPTIONS: readonly SetupOption[] = ['packages', 'root_keys', 'user_keys'];
export type SetupOptions = { [K in SetupOption]: { enabled: boolean; value: SetupValues[K] } };
export type SetupOverride<K extends SetupOption> = { mode: 'off' } | { mode: 'custom'; value: SetupValues[K] } | { mode: 'extra'; add: string[] };
export type SetupOverrides = { [K in SetupOption]?: SetupOverride<K> };

// authorized_keys of root and of the user as the agent found them; managed: in the configuration or added by the agent
export interface AccessKey {
  account: string;
  type: string;
  fingerprint: string;
  comment?: string;
  options?: boolean;
  managed: boolean;
  // outside the configuration and validated by an admin: no badge
  acknowledged?: boolean;
}
export interface AccessReport {
  // error: agent of the signed manifest era that could not read it (keys not checked)
  status: 'ok' | 'error';
  detail?: string;
  keys: AccessKey[];
}

export interface SetupState {
  checkedAt: number;
  user: string;
  // log_forward: role, the log server the host sends to; silent, conform on the host but the server receives nothing
  modules: { module: SetupOption; state: 'ok' | 'drift' | 'na' | 'error'; detail?: string; role?: string; silent?: boolean }[];
  // options that differ from the values of the host
  drift: number;
  access?: AccessReport;
}

export interface SetupProfile {
  autoApply: boolean;
  options: SetupOptions;
  fastfetch: string;
  starship: string;
}

export type StackAction = 'docker_up' | 'docker_stop' | 'docker_restart' | 'docker_update' | 'docker_recreate';
export type JobAction = 'apt_report' | 'apt_update' | 'apt_upgrade' | 'apt_full_upgrade' | 'apt_autoremove' | 'reboot' | 'shutdown' | 'lock' | 'agent_update' | 'docker_check' | StackAction | 'setup_apply' | 'backup_run' | 'backup_install' | 'offsite_run' | 'db_restore' | 'apt_auto_set';
export type JobStatus = 'running' | 'success' | 'failed';

export interface Job {
  id: string;
  hostId: string;
  hostName: string;
  action: JobAction;
  packages: string[];
  stack: string | null;
  service: string | null;
  modules: SetupOption[] | null;
  backupJobName?: string | null;
  method?: 'apt' | 'docker' | null;
  // db_restore: what is restored where (hub/src/dbRestore.ts)
  dbRestore?: { kind: 'mongodb' | 'postgres'; source: string; target: string; container?: string } | null;
  trigger: 'manual' | 'schedule' | 'retry' | 'homeassistant' | 'enroll';
  // upgrades: what waited for the next wave and the job installs too (package names, image references)
  alsoPending?: string[];
  // who launched it (manual and Home Assistant jobs)
  by?: JobBy | null;
  status: JobStatus;
  createdAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  log?: string;
}

// Who did something (hub/src/types.ts AuditActor): keyName is the API key, or the MQTT topic of a Home Assistant command
export type ActorKind = 'user' | 'apiKey' | 'homeassistant' | 'cli' | 'agent' | 'anonymous';
export interface JobBy {
  kind: ActorKind;
  name: string | null;
  keyName?: string;
}

export const AUDIT_CATEGORIES = ['auth', 'account', 'apiKey', 'host', 'job', 'settings', 'setup'] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

// One entry of the journal of the key actions (admins only)
export interface AuditEntry {
  id: string;
  at: string;
  category: AuditCategory;
  action: string;
  actor: { kind: ActorKind; name: string | null; profile: string | null; keyName: string | null };
  ip: string | null;
  target: { kind: string; id?: string; name?: string } | null;
  details: Record<string, unknown> | null;
  ok: boolean;
  error: string | null;
  count: number;
}

export interface AuditQuery {
  actor?: string;
  category?: AuditCategory;
  from?: string;
  before?: string;
}

// Alerts of a host for one day (timeline of the host page): latest observed level of the day in each domain and
// its reasons; null: not followed that day (no APT, agent not connected...)
export type AlertLevel = 'ok' | 'warn' | 'alert';
// Instant commands the UI offers on the UPS (same list as hub and agent)
export type UpsCommand = 'beeper.enable' | 'beeper.disable' | 'beeper.mute' | 'test.battery.start.quick';

export interface DayAlert {
  level: AlertLevel;
  reasons: string[];
}
export interface HostAlertDay {
  day: string;
  domains: Record<string, DayAlert | null>;
}

// Live status (hub monitoring.ts): domains (connection, updates, backups...) and, in each, the followed
// elements. Domains are given by the hub, the interface does not list them.
// A domain missing from a host does not apply to it; unknown: it applies but cannot be read now.
export interface DomainMeta {
  id: string;
  label: string;
  icon: string;
}
export interface Check {
  key: string;
  label: string;
  level: AlertLevel;
  reason?: string;
}
export interface DomainStatus {
  level: AlertLevel | 'unknown';
  checks: Check[];
  reason?: string;
}
export interface HostStatus {
  level: AlertLevel;
  domains: Record<string, DomainStatus | undefined>;
}
export interface StatusView {
  domains: DomainMeta[];
  hosts: Record<string, HostStatus | undefined>;
  // same shape: connection (native checks of the source) and services (probes) only
  equipments: Record<string, HostStatus | undefined>;
}

// Sites described in the settings (display order of the dashboard), one per host.
export type SiteKind = 'main' | 'vpn' | 'external';
export type SiteFormat = 'large' | 'medium' | 'small';
export interface SiteConfig {
  id: string;
  name: string;
  kind: SiteKind;
  format: SiteFormat;
  color: TagColor;
}

// Tags of the hosts (several per host), colour chosen at creation (see hub TAG_COLORS).
export const TAG_COLORS = ['zinc', 'red', 'orange', 'amber', 'lime', 'emerald', 'teal', 'sky', 'blue', 'violet', 'pink'] as const;
export type TagColor = (typeof TAG_COLORS)[number];
export interface TagConfig {
  id: string;
  name: string;
  color: TagColor;
}

export type Profile = 'admin' | 'operator' | 'viewer';

export interface Me {
  username: string;
  displayName: string;
  profile: Profile | 'superadmin';
  // temporary password: it must be replaced before using the app
  mustChangePassword: boolean;
  // passkeys: offered by the hub (WEBAUTHN_RP_ID), required for the admins (MFA_REQUIRED) and for this account, used by
  // this session
  mfa: { available: boolean; adminsRequired: boolean; required: boolean; satisfied: boolean };
  // optional features of the hub (environment variables, e.g. FEATURE_STANDARDISATION)
  features: { standardisation: boolean };
  // release channel of the hub (CHANNEL env): the dev channel shows a banner
  channel: 'dev' | 'prod';
}

export interface AuthStatus {
  // fresh install: log in as superadmin with the password printed in the hub logs
  noAccounts: boolean;
  // Secure attribute the session cookie gets on this request: refused by the browser over plain http
  cookieSecure?: boolean;
  // how the request reached the hub (hub/src/transport.ts): https up to the browser, hop in clear behind a proxy
  transport?: { https: boolean; hopClear: boolean };
  // TLS port of the UI when the page is in http and there is one (HTTPS_PORT)
  httpsUrl?: string | null;
  user: Me | null;
}

export interface ApiKey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface Account {
  id: string;
  username: string;
  displayName: string;
  profile: Profile;
  createdAt: string;
  lastLoginAt: string | null;
  mustChangePassword: boolean;
  // no password: the account only opens with its API key
  hasPassword: boolean;
  apiKeys: ApiKey[];
  // sessions open in a browser
  sessions: number;
  passkeys: number;
}

// A passkey of the account (GET /api/account/passkeys)
export interface Passkey {
  id: string;
  name: string;
  // synced by its provider (password manager…) rather than bound to one device
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  credentialId: string;
  // public key (SPKI), to hand to the agents (homelab#306); null for a type it cannot be written in
}

// Answer of a login whose account has a passkey: no session yet, the browser answers the challenge
export interface PasskeyChallenge {
  passkey: { ticket: string; options: PublicKeyCredentialRequestOptionsJSON };
}

// A browser session of the account (GET /api/account/sessions)
export interface AccountSession {
  id: string;
  createdAt: string | null; // null: opened before the sessions were described
  lastSeenAt: string | null;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

// Secret shown once: a temporary password or a new API key; none for an account created without password
export interface AccountSecret {
  user: Account;
  temporaryPassword?: string;
  apiKey?: string;
}

// What a home-assistant role publishes (homelab#448), see hub/src/homeassistant/publication.ts
export type HaLine = 'apt' | 'docker' | 'backup';
export type HaLineMode = 'none' | 'summary' | 'hosts';
export type HaRoleMode = 'alerts' | 'devices' | 'info';
export interface HaRolePublication {
  id: string;
  mode: HaRoleMode;
  sensors: boolean; // CPU / memory of the Omada devices
}
export interface HaPublication {
  tops: boolean;
  lines: Record<HaLine, HaLineMode>;
  actions: { apt: boolean; docker: boolean };
  options: { ups: boolean; sessions: boolean; diagnostics: boolean; agentUpdate: boolean };
  roles: HaRolePublication[];
}
export interface HaPreview {
  devices: number;
  entities: number;
  actions: number;
  blocks: Record<'general' | 'hosts' | 'roles', { devices: number; entities: number }>;
}

// A home-assistant role as its screen shows it (homelab#361): the broker its Home Assistant is connected to, the whole
// homelab (full) or one site, what is published and the state of its bridge.
export interface HomeAssistantSettings {
  id: string;
  name: string;
  brokerId: string;
  mode: 'full' | 'site';
  siteId: string | null;
  topic: string;
  discoveryPrefix: string;
  publicUrl: string;
  publication: HaPublication;
  // the roles of the hub it may publish; info: PBS, PVE, MQTT broker, logs (nothing to choose)
  hubRoles: { id: string; name: string; type: 'omada' | 'esphome' | 'info' }[];
  // full mode only
  groupBySite: boolean;
  status: {
    state: 'disabled' | 'connecting' | 'connected' | 'error';
    error: string | null;
    devices: number;
    lastPublishAt: string | null;
  };
}

// name empty: « Home Assistant » (full), « Home Assistant — <site> » (site); publication, groupBySite absent: kept
export interface HomeAssistantInput {
  name?: string;
  brokerId: string;
  mode: 'full' | 'site';
  siteId?: string;
  topic: string;
  discoveryPrefix: string;
  publicUrl: string;
  publication?: HaPublication;
  groupBySite?: boolean;
}

// Publication of the updates (hub/src/updateWaves.ts): as they come, or 1 to 3 waves a day (HH:MM, time zone of the hub)
export type UpdatePublication = { mode: 'continuous' } | { mode: 'waves'; times: string[] };

export interface AgentSettings {
  autoUpdate: boolean;
  hubUrl: string; // empty: the address used in the browser
  checkIntervalHours: number; // not used in waves
  publication: UpdatePublication;
  agentPort: number; // TLS port given to the agents (published port of the hub)
  tailscaleHub: string; // hub on the tailnet (host or IP); empty: the Tailscale access network is not offered
  // signed: release signature checked by the agents (unsigned: development build)
  // floor: version floor embedded in the release agents (anti-rollback), null in a development build
  binaries: { os: 'linux' | 'windows'; arch: string; sha256: string; version: string | null; signed: boolean; floor: string | null }[];
  tls: {
    agentUrl: string | null; // null: invalid hub URL
    serverPin: string;
    caFingerprint: string;
    upgradeCommand: string | null;
    uninstallCommand: string | null;
  };
}

export interface InstallInfo {
  installCommand: string | null; // null: invalid hub URL
  haosToken: string | null; // Home Assistant OS add-on (same code), null: invalid hub URL
  expiresAt: string;
}

export class ApiError extends Error {
  status: number;
  // the whole answer (flags of some errors, e.g. edit: the form is to open)
  data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// Brute-force protection of the hub (homelab#292): the French message of a 429, null for any other error.
export function tooManyAttemptsMessage(err: unknown) {
  if (!(err instanceof ApiError) || err.status !== 429) return null;
  const s = Number(err.data.retryAfter) || 0;
  const wait = s >= 60 ? `${Math.ceil(s / 60)} min` : `${Math.max(1, s)} s`;
  return `Trop de tentatives, réessayez dans ${wait}.`;
}

// Errors of the account routes (hub/src/routes/users.ts), in French
const ACCOUNT_ERRORS: Record<string, string> = {
  'username already taken': "Ce nom d'utilisateur est déjà pris",
  'reserved username': "Ce nom d'utilisateur est réservé",
  'cannot demote the last admin': 'Impossible de rétrograder le dernier admin',
  'cannot delete the last admin': 'Impossible de supprimer le dernier admin',
  'cannot delete your own account': 'Impossible de supprimer votre propre compte',
};

export const accountErrorMessage = (err: unknown) => ACCOUNT_ERRORS[(err as Error).message] ?? (err as Error).message;

// Rules of a new password (hub/src/passwordPolicy.ts)
export const PASSWORD_MIN_LENGTH = 12;

const PASSWORD_ERRORS: Record<string, string> = {
  'password too short': `Mot de passe trop court : ${PASSWORD_MIN_LENGTH} caractères minimum.`,
  'password too common': 'Mot de passe trop courant (présent dans les listes de mots de passe divulgués) : choisissez-en un autre.',
  'password same as username': 'Le mot de passe ne doit pas être le nom du compte.',
  'current password is wrong': 'Mot de passe actuel incorrect.',
};

export function passwordErrorMessage(err: unknown) {
  return tooManyAttemptsMessage(err) ?? PASSWORD_ERRORS[(err as Error).message] ?? (err as Error).message;
}

// Last input of the user (keyboard, pointer). The requests made after a minute without any are refreshes of the UI:
// they carry x-hm-background, so that an open tab does not keep the session alive (idle timeout, hub/src/auth.ts).
const IDLE_AFTER_MS = 60_000;
let lastInput = Date.now();
for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  window.addEventListener(type, () => (lastInput = Date.now()), { capture: true, passive: true });
}

// Sensitive actions (homelab#291): the hub asks for the passkey again (403 reauth_required); the prompt of the UI
// (components/ReauthPrompt.tsx) gets it, then the request is sent once more. It rejects when the user cancels.
let reauthPrompt: (() => Promise<void>) | null = null;
export function setReauthPrompt(prompt: (() => Promise<void>) | null) {
  reauthPrompt = prompt;
}

async function request<T>(method: string, url: string, body?: unknown, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (Date.now() - lastInput > IDLE_AFTER_MS) headers['X-HM-Background'] = '1';
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event('hm:unauthorized'));
    if (res.status === 403 && data.error === 'reauth_required' && reauthPrompt && !retried) {
      await reauthPrompt();
      return request<T>(method, url, body, true);
    }
    throw new ApiError(res.status, data.error ?? data.message ?? `HTTP ${res.status}`, data);
  }
  return data as T;
}

// Backups of the Proxmox Backup Server (hub/src/pbs.ts)
export type BackupState = 'ok' | 'stale' | 'failed' | 'gone' | 'task_failed' | 'disabled' | 'not_synced';

// PVE backup job writing a group (hub/src/pve.ts)
export interface PveJobRef {
  id: string;
  schedule: string;
  scheduleText: string;
  enabled: boolean;
  nextRun: number | null;
  storage: string;
  store: string | null;
  ns: string | null;
}

export interface PveTaskResult {
  upid: string;
  at: number;
  ok: boolean;
  error?: string;
}

export interface BackupSnapshot {
  t: number;
  verify: 'ok' | 'failed' | null;
  size?: number | null;
  note?: string | null;
  automatic?: boolean; // Home Assistant: made by the automatic backups
}

export interface BackupGroup {
  id: string;
  store: string;
  ns: string;
  type: string; // host | vm | ct
  backupId: string;
  comment?: string;
  owner?: string;
  count: number;
  lastBackup: number;
  size: number | null;
  verify: 'ok' | 'failed' | null;
  hostId: string | null;
  staleHours?: number | null;
  gone?: boolean;
  seenAt: string;
  state: BackupState;
  // last snapshots, oldest first; size and note when known (PBS: snapshot comment, Home Assistant: backup name)
  times?: BackupSnapshot[];
  threshold: number | null; // hours; null: no rhythm known, never late
  thresholdSource: 'manual' | 'learned' | 'retention' | 'schedule' | 'none';
  interval: number | null; // rhythm (ms), learned, from the retention or the PVE schedule
  // vzdump: attached by Proxmox VE; managed: written by a backup job of the hub; haos: destination of the
  // Home Assistant backups of a HAOS host (not on the PBS); pve-storage: vzdump archives of a guest on a storage of
  // Proxmox VE other than the followed PBS (not on the PBS). None is attached by hand.
  source?: 'vzdump' | 'managed' | 'haos' | 'pve-storage';
  // copy to the secondary PBS (hub/src/offsite.ts); null: never set
  offsite: BackupOffsite | null;
  pve: { cluster: string; vmid: number; tz: string; jobs: PveJobRef[]; lastTask?: PveTaskResult | null } | null;
  managed: {
    jobId: string;
    name: string;
    tz: string;
    schedule: string;
    scheduleText: string;
    connectEveryDays?: number; // run on connection of the agent instead of the schedule
    enabled: boolean;
    synced: boolean;
    lastRun?: { at: number; ok: boolean; error?: string | null; dumps?: DumpInfo[] } | null;
    kind?: BackupJobKind;
    database?: DatabaseDump | null;
    plugin?: JobPlugin | null;
  } | null;
  placeholder?: boolean; // expected by a job, never seen on the PBS
  unlisted?: boolean; // pve-storage: archives hidden from the token, count unknown, dated from the last successful task
  ha?: {
    agentId: string;
    automatic: boolean; // the automatic backups go to this destination
    scheduleText: string | null; // null: not automatic
    tz: string;
    next: number | null;
    lastAttempted: number | null;
    lastCompleted: number | null;
    failedAt: number | null; // last automatic backup that did not reach this destination
    error: string | null; // destination that could not be listed
  } | null;
}

// Group of the PBS attached to no host: not followed
export interface BackupOrphan {
  id: string;
  store: string;
  ns: string;
  type: string;
  backupId: string;
  comment: string | null;
  lastBackup: number;
  count: number;
  gone: boolean;
  // kept from a deleted host
  archived: { host: string; at: number } | null;
}

// Volume uploaded and time spent by the backups of one day (hub pbsStats.ts)
export interface BackupStatsView {
  days: { day: number; uploaded: number; duration: number; count: number; failed: number }[];
  // last 30 days of each group (by id), oldest first
  groups: Record<string, { uploaded: number; duration: number; failed: number }[]>;
}

// Fill level of the datastores per day, oldest first (hub pbsStats.ts usageView)
export interface BackupUsageView {
  main: Record<string, { day: number; used: number; total: number }[]>;
  offsite: { day: number; used: number; total: number }[];
}

export interface BackupsView {
  statsError: string | null;
  // main PBS connected: its groups, datastores and the jobs of the hosts (the backups of Home Assistant and
  // the Proxmox VE clusters are shown without it)
  connected: boolean;
  // secondary PBS of the copies; null: not connected
  offsite: {
    host: string;
    store: string;
    polledAt: string | null;
    pollError: string | null;
    usage: { total: number; used: number; avail: number } | null;
    series: OffsiteSeriesView;
  } | null;
  polledAt: string | null;
  pollError: string | null;
  datastores: { store: string; total: number; used: number; avail: number }[];
  clusters: { id: string; name: string; polledAt: string | null; pollError: string | null; guests: number }[];
  groups: BackupGroup[];
  orphans: BackupOrphan[];
  // jobs set aside at the disconnection of the main PBS, to restore from the host card
  cached: { id: string; hostId: string; name: string; store: string; ns: string; backupId: string; schedule: string; connectEveryDays: number | null; enabled: boolean; at: string }[];
}

// Read-only mount of a snapshot of a PBS (hub/src/pbsMount.ts): one in all the hub, on the host that has it
export type PbsMountSource = 'main' | 'offsite';
export interface PbsMount {
  state: 'mounting' | 'mounted' | 'unmounting';
  source: PbsMountSource;
  pbsHostId: string;
  groupId: string;
  label: string;
  store: string;
  ns: string;
  type: 'host' | 'ct';
  backupId: string;
  time: number; // unix s
  archive: string;
  tokenId: string;
  path?: string;
  slow?: boolean;
  restoring?: boolean; // read by a database restore: unmounted by the hub when it ends
  startedAt: string;
  mountedAt?: string;
  unmounted?: boolean;
  revoked?: boolean;
  error?: string | null;
}
export interface PbsMountOverview {
  sources: { id: PbsMountSource; label: string; host: string | null; ready: boolean; reason: string | null }[];
  active: { hostId: string; hostName: string } | null;
  mountRoot: string;
}
export interface PbsMountGroup {
  id: string;
  label: string;
  store: string;
  ns: string;
  type: 'host' | 'ct';
  backupId: string;
  hostName: string | null;
  lastBackup: number | null;
}
export interface PbsMountSnapshot {
  time: number;
  size: number | null;
  comment: string | null;
  verify: 'ok' | 'failed' | null;
  archives: { name: string; size: number | null; encrypted: boolean }[];
}
// File explorer of a backup (hub/src/pbsBrowse.ts): the catalog of a snapshot read on the PBS, small files downloaded
export interface BrowseOpen {
  session: string;
  label: string;
  store: string;
  ns: string;
  source: PbsMountSource;
  sourceLabel: string;
  snapshots: PbsMountSnapshot[];
}
export interface BrowseEntry {
  name: string;
  kind: 'dir' | 'file' | 'link' | 'other';
  size: number | null;
  mtime: number | null; // unix s
}
export interface BrowseList {
  path: string;
  entries: BrowseEntry[];
  total: number; // in the directory
  matched: number; // after the filter, before the cut
}
// what one download may hold (hub/src/pbsBrowse.ts)
export const BROWSE_MAX_FILES = 100;
export const BROWSE_MAX_BYTES = 100 << 20;

export interface PbsMountDestinations {
  pbsHost: { id: string; name: string | null; reason: string | null };
  defaultHostId: string | null;
  hosts: { id: string; name: string; siteId: string | null; online: boolean; isPbsHost: boolean; slow: boolean; reach: { ok: boolean; error: string | null } }[];
  // hosts whose agent cannot mount, with every prerequisite
  excluded: { id: string; name: string; reason: string; checks: Record<'online' | 'agent' | 'os' | 'fuse' | 'pbsClient', { ok: boolean | null; note: string | null }> }[];
}

// Restore of a database dump into a new database (hub/src/dbRestore.ts)
export type DbKind = 'mongodb' | 'postgres';
export interface DbRestoreGroup extends PbsMountGroup {
  kind: DbKind;
  supported: boolean;
}
export interface DbRestoreSnapshot extends Omit<PbsMountSnapshot, 'archives'> {
  archives: { name: string; size: number | null; encrypted: boolean; kind: DbKind; database: string; supported: boolean }[];
}
export interface DbRestoreContainer {
  container: string;
  image: string | null;
  jobId: string | null; // backup job of the host whose credentials are reused
  jobName: string | null;
  authenticated: boolean;
  needsAuth: boolean; // no job and the server asks for credentials: to be typed
}
// one prerequisite of a restore target: met, not met, unknown (agent offline or too old to tell)
export interface DbRestoreCheckItem {
  ok: boolean | null;
  note: string | null;
}
export interface DbRestoreTarget {
  id: string;
  name: string;
  siteId: string | null;
  online: boolean;
  checks?: { agent: DbRestoreCheckItem; online: DbRestoreCheckItem; os: DbRestoreCheckItem; fuse: DbRestoreCheckItem; pbsClient: DbRestoreCheckItem; engine: DbRestoreCheckItem };
  containers: DbRestoreContainer[];
  reason: string | null;
}
export interface DbRestoreTargetInput {
  kind?: DbKind;
  hostId: string;
  container: string;
  jobId?: string;
  username?: string;
  password?: string;
  authSource?: string;
  target: string;
}
export interface DbRestoreCheck {
  ok: boolean;
  tools: string;
  databases: { name: string; size: number }[];
  exists: boolean;
  free: number;
  freeTmp: number;
  error: string | null;
}

// Agent that administers a PBS (hub/src/pbsAgent.ts): host, PBS installed on it or in a container
export interface PbsAgentLink {
  hostId: string;
  mode: 'native' | 'container';
  container?: string;
}

// What the agent of a host found (rpc pbs_detect)
export interface PbsDetected {
  found: boolean;
  mode?: 'native' | 'container';
  container?: string;
  version?: string;
  datastores?: string[];
  port?: number; // 0: the container does not publish the API
  fingerprint?: string;
  url?: string; // suggested from the addresses of the host
  tailscaleUrl?: string; // same port on the Tailscale address of the host
}

// Token created by the agent of a PBS or a PVE node: rights granted, and those removed from the token.
// rotated: it existed without the hub holding its secret, it was created again.
export interface PbsTokenOutcome {
  created: boolean;
  rotated?: boolean;
  applied: string[];
  removed: string[];
}

// Changes of the main PBS (hub pbsChanges.ts, homelab#378): what the admin decides after datastores were removed, groups
// moved from a datastore to another or the server replaced.
type HostRef = { id: string; name: string };
export interface PbsChanges {
  stores: string[]; // datastores of the main PBS at its last poll
  removedStores: string[]; // datastores no longer there that the hub still knows something of
  server: { at: number; url: string; currentUrl: string; agentChanged: boolean; certChanged: boolean } | null;
  moved: {
    id: string; // old group (gone)
    to: string;
    label: string;
    ns: string;
    fromStore: string;
    toStore: string;
    fromHost: HostRef | null;
    toHost: HostRef | null;
    carry: { hostId: boolean; staleHours: boolean; offsite: boolean; conflict: string | null };
  }[];
  vanished: { id: string; label: string; store: string; ns: string; storeRemoved: boolean; host: HostRef | null; lastBackup: number; count: number; candidates: number }[];
  jobs: { id: string; name: string; store: string; ns: string; backupId: string; host: HostRef }[];
  nextcloud: { host: HostRef; stores: string[] }[];
  pve: { cluster: string; job: string; storage: string; store: string; guests: number }[];
}
export interface PbsChangesApply {
  move?: string[];
  forget?: string[];
  keep?: string[];
  jobs?: { id: string; store: string }[];
}
export interface PbsChangesReport {
  moved: number;
  forgotten: number;
  kept: number;
  jobs: number;
  errors: string[];
}
export interface PbsServerReport {
  hosts: string[];
  reader: boolean;
  revoked: string[];
  pending: boolean; // a token not created: to be run again
  errors: string[];
}

export interface PbsSettings {
  connected: boolean; // address and monitoring token
  // hosts whose local policy refuses this PBS (another one pinned): their backups fail until unlocked on the host
  pinRefused?: { id: string; name: string; pinFile: string }[];
  agent?: PbsAgentLink;
  url: string;
  fingerprint: string;
  tokenId: string;
  hasSecret: boolean;
  clientImage?: string;
  mountRoot: string;
  retryAfterHours?: number; // second pass of the failed backups, 0: none (absent: 4)
  tailscaleUrl?: string; // PBS address for the hosts of the Tailscale access network
  polledAt?: string;
  pollError?: string | null;
}

// Copy of a group to the secondary PBS: enabled, and what the poll of the secondary found
export interface BackupOffsite {
  enabled: boolean;
  jobId: string; // sync job of its datastore and namespace
  since: number;
  error?: string | null;
  lastBackup?: number | null;
  count?: number;
  verify?: 'ok' | 'failed' | null;
  size?: number | null;
  // last snapshots on the secondary, oldest first (timeline of the copy)
  times?: BackupSnapshot[];
  // last run of its sync job, for this group
  lastRun?: { start: number; end: number; ok: boolean; error?: string } | null;
  // run of its sync job on the secondary, followed by the hub as a job (console, Activité); current: this
  // group is the one being copied
  running?: { upid: string; start: number; jobId: string; current?: boolean } | null;
  // ok, pending (a verified snapshot of the main PBS newer than the copy), late (missed by a daily series),
  // failed; null: not copied
  state: 'ok' | 'pending' | 'late' | 'failed' | null;
  // why the last verified snapshot cannot be copied now (immediate copy), null: it can
  adhocBlocked?: string | null;
}

// Whether a group can be copied now (hub routes/offsite.ts checkOffsite)
export interface OffsiteCheck {
  ok: boolean;
  error?: string;
  // namespace to create first on the secondary: the levels missing and the commands creating them
  namespace?: { ns: string; store: string; missing: string[]; commands: string[] };
  // datastore the copy is taken over from (same group copied from another datastore)
  replaces?: string;
}

export interface BackupOffsiteInput {
  enabled: boolean;
}

// Daily series of the copies, started by the agent of the secondary PBS (hub offsite.ts seriesView)
export interface OffsiteSeriesView {
  startTime: string; // HH:MM
  tz: string;
  jobs: number; // sync jobs (datastore + namespace) copied
  active: boolean; // the agent starts the series (else: agent to update, no copy)
  agentOnline: boolean;
  error: string | null;
  day: string | null; // last series started (YYYY-MM-DD)
  total: number; // jobs of that series
  pending: number; // not started yet
  running: string | null; // label of the job running, or another sync of the secondary
  nextStart: number | null; // unix ms
}

// Secondary PBS (hub/src/routes/offsite.ts); the tokens are created by the agents of both PBS
export interface PbsRemoteSettings {
  connected: boolean; // address, target datastore and both tokens
  agent?: PbsAgentLink;
  url: string;
  tailscaleUrl?: string;
  fingerprint: string;
  store: string;
  tokenId: string;
  hasSecret: boolean;
  readerTokenId: string;
  hasReaderSecret: boolean;
  polledAt?: string;
  pollError?: string | null;
  usage?: { store: string; total: number; used: number; avail: number } | null;
  startTime: string;
  series: OffsiteSeriesView;
}

export interface PbsRemoteInput {
  url: string;
  tailscaleUrl?: string;
  fingerprint: string;
  agent?: PbsAgentLink;
  startTime?: string;
}

export interface PbsTestResult {
  ok: boolean;
  error?: string;
  datastores?: string[];
}

// the token is created by the agent of the PBS (createPbsToken), not part of the form
export interface PbsSettingsInput {
  url: string;
  fingerprint: string;
  agent?: PbsAgentLink;
  clientImage?: string;
  mountRoot: string;
  retryAfterHours?: number;
  tailscaleUrl?: string;
}

// Backups of directories run by the agent (hub/src/backupJobs.ts)
export interface BackupArchive {
  name: string;
  path: string;
}

// Kind of backup job: directories, or the dump of databases (agent/database.go), one archive per dump in workDir
export type BackupJobKind = 'directories' | 'postgres' | 'mongodb' | 'nextcloud';
// kinds of the form of a job (nextcloud: jobs of the plugin only)
export type DatabaseKind = 'postgres' | 'mongodb';

// generated by the Nextcloud AIO plugin (part: database, config, user:<id>): changed through it only
export interface JobPlugin {
  name: 'nextcloud';
  part: string;
}

export interface DatabaseDump {
  mode?: 'databases' | 'cluster' | 'database' | 'config'; // postgres: databases | cluster; nextcloud: database | config
  databases: string[];
  container?: string; // mongodb
  username?: string; // mongodb
  password?: string; // mongodb: write-only in the API
  authSource?: string; // mongodb: default admin
  workDir: string;
  keep: number; // dumps kept on the host after the backup (0: removed once sent)
}

// Size of a dump of a run and of its database (-1: unknown)
export interface DumpInfo {
  archive: string;
  database?: string;
  dbSize: number;
  dumpSize: number;
}

// What the agent found for a database job (button Vérifier of the form)
export interface BackupEstimate {
  name: string;
  path: string;
  files: number;
  size: number;
  excluded: { files: number; size: number; top: { path: string; size: number; dir?: boolean }[] };
  error?: string;
  partial?: boolean; // walk stopped: the figures are a minimum
}

export interface DatabaseCheck {
  tools: string;
  databases: { name: string; size: number }[];
  missing: string[];
  free: number; // bytes, -1: unknown
}

export interface BackupJob {
  id: string;
  hostId: string;
  name: string;
  archives: BackupArchive[];
  excludes: string[];
  store: string;
  ns: string;
  backupId: string;
  group: string;
  schedule: string;
  connectEveryDays: number | null;
  timezone: string;
  enabled: boolean;
  kind: BackupJobKind;
  database: DatabaseDump | null;
  plugin: JobPlugin | null;
  lastRun: { start: number; end: number; ok: boolean; error: string | null; trigger: string; jobId: string | null; dumps?: DumpInfo[] } | null;
}

export interface BackupJobInput {
  name: string;
  archives: BackupArchive[];
  excludes: string[];
  store: string;
  ns?: string; // fixed by the hub (Hosts)
  backupId?: string;
  schedule: string;
  connectEveryDays?: number | null; // roaming hosts: run on connection, at most every N days (the schedule is ignored)
  timezone?: string;
  enabled: boolean;
  kind?: BackupJobKind; // creation only
  database?: DatabaseDump | null;
}

// /etc/homelab-agent/policy.json of a host (file "": none, everything accepted); unlocked on the host only
export interface HostPolicy {
  file: string;
  invalid: boolean;
  agentInstall: boolean;
  deny: string[];
  pbsFingerprints: string[];
  pinPbs: boolean;
  pinnedPbs: string;
  pinFile: string;
  pbsRefused: boolean;
}

export interface HostBackupJobs {
  // PBS client: installed (native), image present (docker), directory CLI of a Windows host (cli), none;
  // how it can be installed
  mode: 'native' | 'docker' | 'cli' | null;
  install: ('apt' | 'docker')[];
  // Windows: the directory CLI of Nimbus Backup, installed by hand at clientPath (one directory per
  // job, no exclusion, no database)
  windows: boolean;
  clientPath: string | null;
  // database jobs: kinds the agent found usable on the host (null: agent to update)
  databases: DatabaseKind[] | null;
  estimate: boolean;
  supported: boolean;
  // store: datastore of the rights of the token ('*': namespace Hosts of every datastore), when created by the hub
  credential: { tokenId: string; updatedAt: string; store: string | null } | null;
  sync: { hash: string; at: string; error: string | null; current: boolean } | null;
  pbsReady: boolean;
  // local policy of the host, read only (null: agent too old to report it); pbsRefused: the agent refuses the main PBS
  policy: HostPolicy | null;
  pbsAgent: boolean; // the agent of the PBS can create the token of the host
  datastores: string[];
  // retention the PBS applies to the namespace Hosts of each datastore; null: no pruning
  retention: Record<string, { keep: string; schedule: string | null; ns: string } | null>;
  timezone: string;
  // Nextcloud AIO plugin: shown (FEATURE_BACKUP_NEXTCLOUD_AIO of the hub), instance found here, settings of the host
  nextcloudPlugin: boolean;
  nextcloud: boolean;
  nextcloudSettings: NextcloudSettings | null;
  // kept when the main PBS was disconnected (#190): the settings of the plugin (restored from its dialog)
  // and the jobs entered by hand (restored or dropped one by one)
  nextcloudPrevious: NextcloudSettings | null;
  cache: { at: string; jobs: BackupJob[] } | null;
  jobs: BackupJob[];
}

// What a disconnection removes (hub/src/disconnect.ts), and what it did
export interface PbsDisconnectPreview {
  monitorToken: string | null;
  remote: { host: string | null; tokenId: string | null; readerTokenId: string | null } | null;
  hosts: { name: string; tokenId: string | null; jobs: number; nextcloud: boolean }[];
  groups: number;
}
// tokens of the hosts regenerated at once (#205): offline hosts are skipped (the old secret would die before they get the new one)
export interface PbsRotateTarget {
  id: string;
  name: string;
  tokenId: string;
  online: boolean;
}
export interface PbsRotateReport {
  rotated: string[];
  skipped: string[];
  errors: { name: string; error: string }[];
}
export interface DisconnectReport {
  revoked: string[];
  users: string[];
  syncJobs: number;
  remote: boolean;
  hosts: number;
  cachedJobs: number;
  groups: number;
  errors: string[];
}

// Nextcloud AIO plugin of a host (hub/src/nextcloud.ts): a datastore per part backed up, null: not backed up
export interface NextcloudSettings {
  workDir: string;
  keep: number;
  schedule: string;
  enabled: boolean;
  database: string | null;
  config: string | null;
  users: { id: string; store: string }[];
}

// what the agent found of the instance (agent/nextcloud.go)
export interface NextcloudDiscovery {
  containers: Record<string, string>;
  version: string;
  database: string;
  dbSize: number;
  dbTools?: string;
  dataDir: string;
  configDir: string;
  instanceId: string;
  composeFiles: string[];
  users: { id: string; name: string; path?: string; exists: boolean; error?: string }[];
  free: number;
}

// What the agent of a Proxmox VE node found (rpc pve_detect, hub/src/pveAgent.ts)
export interface PveIface {
  name: string;
  ips: string[];
  default?: boolean; // carries the default route
}
export interface PveDetected {
  found: boolean;
  version?: string;
  cluster?: string; // empty: standalone node
  node?: string;
  nodes?: string[];
  interfaces?: PveIface[];
  port?: number;
  fingerprint?: string;
}

export interface PveCluster {
  id: string;
  name: string;
  url: string;
  fingerprint: string;
  tokenId: string;
  hasSecret: boolean;
  agent?: { hostId: string }; // node whose agent created the token
  timezone?: string;
  polledAt: string | null;
  pollError: string | null;
  guests?: number;
}

// Inventory of a cluster (Rôles › Proxmox VE, hub/src/routes/backups.ts): its nodes with their agent, its guests
// with the host each one is. host null: no agent (unmanaged); ambiguous: a MAC shared with another guest.
export interface OmadaDeviceView {
  mac: string;
  name: string;
  type: EquipmentType;
  model: string;
  ip?: string;
  firmware: string;
  connected: boolean;
  siteId: string;
  equipment: { id: string; name: string } | null;
  candidates: { id: string; name: string; ip: string | null }[];
}
export interface OmadaSiteView {
  id: string;
  name: string;
  homelabSiteId: string | null;
  devices: OmadaDeviceView[];
}
// Site-to-site IPsec VPN of an Omada site, with the gateway that carries it (homelab#261)
export interface OmadaVpnView {
  id: string;
  siteId: string;
  siteName: string;
  name: string;
  enabled: boolean;
  remoteIp?: string;
  localSubnets: string[];
  remoteSubnets: string[];
  // security associations in and out: the tunnel is up for the controller
  established: boolean;
  gateway: { mac: string; name: string; equipment: { id: string; name: string } | null } | null;
  // its probe, once its gateway is an equipment; configured: source and target chosen
  probe: { id: string; name: string; state: ProbeState; message: string | null; configured: boolean } | null;
}

// A VPN probe with its tunnel and what it may ping from (hosts of the local networks) and to (remote networks)
export interface VpnProbeDetail {
  probe: { id: string; name: string; sourceHostId: string; host: string; state: ProbeState; message: string | null };
  vpn: Omit<OmadaVpnView, 'siteName' | 'gateway' | 'probe'>;
  sources: { id: string; name: string; ip: string }[];
  targets: { kind: 'host' | 'equipment'; id: string; name: string; ip: string; gateway: boolean }[];
}
export interface OmadaController {
  id: string;
  name: string;
  polledAt: string | null;
  pollError: string | null;
  vpnError: string | null;
  vpns: OmadaVpnView[];
  sites: OmadaSiteView[];
}

export interface PveInventory {
  id: string;
  name: string;
  url: string;
  carrier: { id: string; name: string } | null;
  polledAt: string | null;
  pollError: string | null;
  nodes: {
    node: string;
    online: boolean;
    host: { id: string; name: string; online: boolean; hasAgent: boolean } | null;
    // agent installation by another node (null: it has an agent)
    install: { eligible: boolean; reasons: string[] } | null;
    installing: boolean;
  }[];
  guests: {
    vmid: number;
    type: 'lxc' | 'qemu';
    name: string;
    node: string;
    status: string;
    host: { id: string; name: string; hasAgent: boolean } | null;
    ambiguous: boolean;
    // agent installation (CT without host only): null for the others
    install: { eligible: boolean; reasons: string[] } | null;
    installing: boolean;
    jobs: { id: string; enabled: boolean; storage: string; nextRun: number | null; scheduleText: string }[];
  }[];
}

// Posture of the installation (hub/src/securityHealth.ts), admins only
export type SecurityStatus = 'ok' | 'warn' | 'bad' | 'unknown';
export interface SecurityCheck {
  id: string;
  label: string;
  status: SecurityStatus;
  detail: string;
  items?: { name: string; status: SecurityStatus; detail: string }[];
}
export interface SecurityHealth {
  checkedAt: string;
  summary: Record<SecurityStatus, number>;
  groups: { id: string; title: string; checks: SecurityCheck[] }[];
}

// Plan / result of the installation of the agent in CT (POST /api/settings/pve/install)
export interface PveInstallTarget {
  kind: 'lxc' | 'node';
  vmid: number;
  name: string;
  node: string;
  eligible: boolean;
  reasons: string[];
  mode: 'create' | 'reuse' | null;
  hostName: string;
  installCurl: boolean;
  jobId?: string;
}

// the token is created by the agent of a node (createPveToken), not part of the form
export interface PveClusterInput {
  name: string;
  url: string;
  fingerprint: string;
  agent?: { hostId: string };
}

// Service probes of a host or an equipment and the MQTT brokers they listen to (hub/src/probes.ts)
export type ProbeSubjectKind = 'host' | 'equipment';
export type ProbeState = 'up' | 'down' | 'unknown';
export type ProbeType = 'mqtt' | 'ping' | 'tcp' | 'http' | 'vpn';
export type ProbeTarget =
  | { type: 'mqtt'; brokerId: string; topic: string; contains?: string }
  | { type: 'ping'; host: string }
  | { type: 'tcp'; host: string; port: number }
  | { type: 'http'; url: string; status?: number; keyword?: string; insecure?: boolean }
  // made by the hub for a site-to-site VPN of Omada; host '': target still to choose (the source is runFrom)
  | { type: 'vpn'; roleId: string; vpnId: string; host: string };

export interface Probe {
  id: string;
  hostId: string | null;
  equipmentId: string | null;
  stack: string | null;
  name: string;
  target: ProbeTarget;
  // hub, or the host whose agent measures a ping
  runFrom: 'hub' | { hostId: string };
  intervalSec: number;
  timeoutSec: number;
  retries: number;
  state: ProbeState;
  since: string | null;
  message: string | null;
  checkedAt: number | null;
  latencyMs: number | null;
}

// Measures of a probe over one day, by state
export interface ProbeDay {
  probeId: string;
  day: string; // YYYY-MM-DD
  up: number;
  down: number;
  unknown: number;
}

// One measure of a probe, over the last hour
export interface ProbeMeasure {
  probeId: string;
  at: string;
  state: 'up' | 'down' | 'unknown';
}

export interface ProbeInput {
  name: string;
  stack?: string;
  target: ProbeTarget;
  intervalSec: number;
  timeoutSec: number;
  retries: number;
  // host whose agent measures a ping; absent: the hub
  sourceHostId?: string;
}

export interface ProbeMeasure {
  state: ProbeState;
  latencyMs?: number;
  message?: string;
}

export type BrokerScheme = 'mqtt' | 'mqtts' | 'ws' | 'wss';

// Service found listening on a host by its agent (agent/roles.go); local: loopback only, not reachable by the hub
export interface RoleCandidate {
  type: 'mqtt-broker' | 'omada-controller' | 'log-server';
  process: string;
  port: number;
  scheme: string;
  local?: boolean;
  // Mosquitto: version and dynamic-security loaded in the process (read by the agent)
  version?: string;
  dynsec?: boolean;
}

// Read-only checks of the agent before enabling dynamic-security on a Mosquitto broker (agent/dynsec_check.go)
export interface DynsecCheck {
  id: string;
  level: 'error' | 'warn' | 'info';
  detail: string;
}
export interface DynsecReport {
  eligible: boolean;
  active: boolean;
  // allow_anonymous of the configuration of the administrator, without the file of HLM: what a reset leaves (absent: agent too old)
  originAnonymous?: boolean;
  version?: string;
  unit?: string;
  confFile?: string;
  checks: DynsecCheck[];
}
// The management of the accounts of a broker (dynamic-security): unavailable (Mosquitto < 2.1, other broker, agent too
// old), available, active (plugin loaded). In the role (security) and, with the checks of the agent, on its own route.
export interface MqttSecurity {
  state: 'unavailable' | 'available' | 'active';
  version?: string;
  // the hub runs the plugin (activated from the settings): the accounts are managed from the host
  managed?: boolean;
  reason?: string;
}
export interface MqttSecurityView extends MqttSecurity {
  report: DynsecReport | null;
  error: string | null;
  enabledAt: string | null;
  clientNotAfter: string | null;
}

// An account of a broker whose dynamic-security the hub runs (hub/src/mqttAccounts.ts); protected: the account of the hub
export interface MqttAccount {
  username: string;
  connected: boolean;
  connections: number;
  roles: string[];
  protected: boolean;
}

// A connection the broker refused (hub/src/refusedLog.ts): the log has the client id and the address, not the user name
export interface MqttRefused {
  clientId: string;
  address: string;
  count: number;
  firstAt: number;
  lastAt: number;
  // an account was made for it from the list, and when: it stays until a connection passes
  account?: string;
  accountAt?: number;
}

// A client connected without an account, read from the log of the broker (hub/src/refusedLog.ts)
export interface MqttAnonymous {
  clientId: string;
  address: string;
  connected: boolean;
  since: number;
  lastAt: number;
}

// Whether a broker run by the hub accepts clients without an account (hub/src/mqttAnonymous.ts)
export interface MqttAnonymousState {
  allowed: boolean; // they can connect and work
  accepted: boolean | null; // its configuration lets them connect (null: the agent could not say)
  legacy: boolean; // the legacy role (every topic) is on the anonymous group
  configurable: boolean; // the agent can change the configuration
}

export interface MqttBrokerView {
  id: string;
  name: string;
  url: string;
  username: string;
  hasPassword: boolean;
  hostId: string;
  hostName: string;
  status: { state: 'connecting' | 'connected' | 'error'; error: string | null } | null;
  probes: number;
}

// Equipment: what is followed without an agent (hub/src/equipments.ts). manual: typed here; the others come from
// their source, which provides type, site, IP and uplink (only the name is edited).
export type EquipmentType = 'gateway' | 'switch' | 'ap' | 'coordinator' | 'bridge' | 'iot' | 'other';
export type EquipmentSource = 'manual' | 'omada' | 'esphome';
export interface Equipment {
  id: string;
  name: string;
  type: EquipmentType;
  siteId: string | null;
  ip: string | null;
  source: EquipmentSource;
  externalId: string | null;
  uplinkId: string | null;
  native: { syncedAt: string; checks: Check[] } | null;
  // roles of the hub it carries (an Omada controller)
  roles: { id: string; type: HubRoleType; name: string }[];
  // an equipment of ESPHome: the name its lines carry, its sub-device (null: the ESP), its logs on
  esphome: { key: string; hostname: string; device: string | null; logs: boolean } | null;
  createdAt: string;
  // vpn: the probe of a site-to-site tunnel, configured once its source and target are chosen (it goes with the equipment)
  probes: { id: string; name: string; state: ProbeState; message: string | null; vpn: { configured: boolean } | null }[];
}
// "" clears siteId, ip, uplinkId; ping (creation): a ping probe on the IP
export interface EquipmentInput {
  name?: string;
  type?: EquipmentType;
  siteId?: string;
  ip?: string;
  uplinkId?: string;
  ping?: boolean;
}

// A role of the hub (hub/src/roleView.ts): what the hub can do through a host, never a secret. url / account: what the
// hub reaches and with which account; summary: what it gives; uses: what relies on it (probes, Home Assistant), a
// role in use is not deleted (absent from the roles of a host).
export type HubRoleType = 'mqtt-broker' | 'pve-cluster' | 'pbs-primary' | 'pbs-offsite' | 'omada-controller' | 'log-server' | 'esphome' | 'home-assistant';
interface HubRoleBase {
  id: string;
  name: string;
  // hub: a role the hub carries itself (esphome, home-assistant), id ''
  carrier: { kind: 'host' | 'equipment' | 'hub'; id: string; name: string };
  hasSecret: boolean;
  url: string;
  account: string;
  status: { state: 'connecting' | 'connected' | 'error'; error: string | null } | null;
  summary: string | null;
  uses?: string[];
}
export type HubRole =
  // anonymous: the broker also accepts connections without an account (null: not checked yet)
  | (HubRoleBase & { type: 'mqtt-broker'; config: { scheme: BrokerScheme; port: number; address: string | null; username: string }; security: MqttSecurity; anonymous?: boolean | null })
  | (HubRoleBase & { type: 'pve-cluster'; config: { cluster: string; url: string; fingerprint: string; tokenId: string; timezone?: string; polledAt?: string; pollError?: string | null; guests?: number } })
  // kept in the settings of the backups (pbsSettings, pbsRemoteSettings), roles once connected
  | (HubRoleBase & { type: 'pbs-primary'; config: { url: string; tailscaleUrl: string; mode: 'native' | 'container'; container: string } })
  | (HubRoleBase & { type: 'pbs-offsite'; config: { url: string; tailscaleUrl: string; store: string; startTime: string } })
  // fingerprint: SHA-256 of its certificate, pinned ("": the system CAs)
  // omadaSite: the site of the controller it reads (id or name), siteId: the site of the homelab of its equipments (#360;
  // absent on a role declared before, which reads nothing until edited)
  | (HubRoleBase & { type: 'omada-controller'; config: { url: string; fingerprint: string; clientId: string; omadaSite?: string; siteId?: string } })
  // a VictoriaLogs: url, its query API; address (null: the one of its host), port and protocol, where the hosts send their
  // journals (target: the whole, '' while the address is unknown); silentHours: a sending host silent that long is a drift
  | (HubRoleBase & { type: 'log-server'; config: { url: string; address: string | null; port: number; protocol: 'tcp'; username: string; silentHours: number; dockerPort?: number }; target: string })
  // carried by the hub, one per site: the broker that carries the detection of the ESPHome devices of the site (Rôles › ESPHome)
  | (HubRoleBase & { type: 'esphome'; config: { siteId: string; brokerId: string; silentHours?: number } })
  // carried by the hub, one per broker: a Home Assistant fed by MQTT discovery, the whole homelab or one site (Rôles › Home Assistant)
  | (HubRoleBase & { type: 'home-assistant'; config: { brokerId: string; mode: 'full' | 'site'; siteId?: string; topic: string; discoveryPrefix: string; publicUrl: string; publication: HaPublication; groupBySite?: boolean } });

export type MqttHubRole = Extract<HubRole, { type: 'mqtt-broker' }>;
export type PveHubRole = Extract<HubRole, { type: 'pve-cluster' }>;
export type OmadaHubRole = Extract<HubRole, { type: 'omada-controller' }>;
export type LogHubRole = Extract<HubRole, { type: 'log-server' }>;
export type EsphomeHubRole = Extract<HubRole, { type: 'esphome' }>;
export type HaHubRole = Extract<HubRole, { type: 'home-assistant' }>;

// ESPHome (homelab#352, #358, Rôles › ESPHome): one role per site, the devices found on its broker.
export type EsphomeRoleInput = { siteId: string; brokerId: string; name?: string; silentHours?: number };
export interface EsphomeSubDevice {
  id: string;
  name?: string;
  tags?: string[];
}
export interface EsphomeDevice {
  key: string; // <broker>/<unique_id>
  brokerId: string;
  uniqueId: string;
  name: string | null;
  ip: string | null;
  mac: string | null;
  version: string | null;
  devices: EsphomeSubDevice[];
  hasInfo: boolean;
  infoError: string | null;
  lwt: 'online' | 'offline' | null;
  lwtAt: string | null;
  level: string | null;
  // its lines forwarded to the log server; the last one received (ms)
  logs: boolean;
  lastLineAt: number | null;
  // why it is mute (null: it is not, or not watched)
  mute: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  // its equipment, the ones of its sub-devices (by id), and the manual equipments it could be linked to while it has none
  equipment: { id: string; name: string } | null;
  subEquipments: Record<string, { id: string; name: string }>;
  candidates: { id: string; name: string; ip: string | null }[];
}
export interface EsphomeRoleView {
  id: string;
  name: string;
  siteId: string;
  brokerId: string;
  brokerName: string;
  // hours without a line before an ESP online is mute (0: not watched)
  silentHours: number;
  status: { state: 'connecting' | 'connected' | 'error'; error: string | null } | null;
  devices: EsphomeDevice[];
}
export interface EsphomeSettings {
  // logServer: the log server the lines go to (null: none declared); shipping: the
  // lines written, dropped and waiting, and the last error of the writing
  logServer: string | null;
  shipping: { sent: number; dropped: number; waiting: number; error: string | null } | null;
  roles: EsphomeRoleView[];
  // the mqtt-broker roles that may be listened to
  brokers: { id: string; name: string }[];
  // the levels of the logger, and the one a device boots at
  levels: string[];
  defaultLevel: string;
}

// a broker or an Omada controller (a Proxmox VE cluster has its own routes, see createPveToken); the secret
// (password, clientSecret): absent keeps the stored one, "" clears it (a controller needs one); carrier on an edit:
// moves the role
export type HubRoleCarrier = { kind: 'host' | 'equipment'; id: string };
export type HubRoleInput = { carrier?: HubRoleCarrier; name: string } & (
  | { type: 'mqtt-broker'; config: { scheme: BrokerScheme; port: number; address?: string; username: string; password?: string } }
  | { type: 'omada-controller'; config: { url: string; fingerprint: string; clientId: string; clientSecret?: string; omadaSite: string; siteId: string } }
  | { type: 'log-server'; config: { url: string; address?: string; port: number; protocol: 'tcp'; username: string; password?: string; silentHours: number; dockerPort?: number } }
);

// Journals of the hosts, read on a log server (hub/src/routes/logs.ts). severity: 0 emerg … 7 debug.
export const LOG_LEVELS = ['emerg', 'alert', 'crit', 'error', 'warning', 'notice', 'info', 'debug'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export interface LogRow {
  // RFC 3339 with the precision of the server: also the cursor of the next page
  time: string;
  hostname: string;
  // host of the hub that sent it (null: a sender the hub does not know), and the name shown
  hostId: string | null;
  hostName: string;
  severity: number;
  level: LogLevel;
  facility: string;
  app: string;
  pid: string;
  message: string;
  remoteIp?: string;
  fields?: Record<string, string>;
}
// what a page of journals is filtered by; lists are sent separated by commas
export interface LogQuery {
  role?: string;
  host?: string[];
  hostname?: string[];
  site?: string[];
  tag?: string;
  severity?: number;
  // worse severities left out: with severity, one level (4 and 4: the warnings only)
  minSeverity?: number;
  app?: string[];
  facility?: string[];
  // the category a journal was received as (esphome, host…); '_none': without one
  source?: string[];
  q?: string;
  notApp?: string[];
  notHostname?: string[];
  // sub-devices of an ESPHome device (field device); deviceSystem: with the lines of the ESP from warning up
  device?: string[];
  deviceSystem?: boolean;
  // read the history hidden by host too (homelab#355)
  showMasked?: boolean;
  // read the benign messages too (homelab#379); ignoreRule: the lines of that rule only
  showIgnored?: boolean;
  ignoreRule?: string;
  // a date (ISO) or a time back from now ("15m", "1h", "7d")
  from?: string;
  to?: string;
}
// history of a host hidden before `since` (ISO); the hosts of a selection with the journals it would hide
export interface LogCutoff {
  hostname: string;
  since: string;
}
// A benign message left out of the journals (homelab#379): a text as written, or a regular expression (RE2) when regex;
// hostnames and apps narrow it (none: everywhere). count: its lines over the range asked, null when it could not be read.
export interface LogIgnoreRuleInput {
  pattern: string;
  regex: boolean;
  hostnames: string[];
  apps: string[];
  comment: string;
  enabled: boolean;
}
export interface LogIgnoreRule extends LogIgnoreRuleInput {
  id: string;
  by: string | null;
  at: string;
  updatedBy?: string | null;
  updatedAt?: string;
  count: number | null;
}
export type LogSelection = Pick<LogQuery, 'role' | 'host' | 'hostname' | 'site' | 'tag'> & { all?: boolean };
export interface LogHits {
  step: string;
  timestamps: string[];
  series: { level: LogLevel; severity: number; values: number[]; total: number }[];
}
// journals per source and per severity (the rows), every severity whatever the filter; sources: the columns, every
// source of the server over the range whatever the sites
export interface LogMatrix {
  sources: string[];
  cells: { source: string; severity: number; count: number }[];
}
export interface LogSource {
  hostname: string;
  hostId: string | null;
  hostName: string;
  lastAt: number;
  count: number;
  errors: number;
}
// A host that sends its journals to a log server (Rôles › Logs). mode: through the standard value, its own value,
// or set by hand on the host (received, not sent by the standardisation). state: ok, received lately; pending, being
// installed; drift, to apply; error, the agent cannot apply it; silent, nothing received.
export interface LogHost {
  hostId: string;
  name: string;
  siteId: string | null;
  online: boolean;
  mode: 'standard' | 'custom';
  lastAt: number | null;
  count: number;
  state: 'ok' | 'pending' | 'drift' | 'error' | 'silent';
  detail: string | null;
  running: boolean;
  // journals of its containers (homelab#347), null: no stack, or not sent by the standardisation
  docker: LogHostDocker | null;
}

// unavailable: the agent cannot set it up; off: not turned on; pending: being set up or removed; ok: received lately;
// drift: to look at (daemon.json changed, stacks to recreate); error: nothing can be sent; silent: nothing received
export interface LogHostDocker {
  enabled: boolean;
  state: 'unavailable' | 'off' | 'pending' | 'ok' | 'drift' | 'error' | 'silent';
  detail: string | null;
  lastAt: number | null;
  recreate: string[];
}
export interface LogHosts {
  role: string;
  silentHours: number;
  // the server could not be read: the states are unknown
  error: string | null;
  hosts: LogHost[];
}

export function logParams(q: LogQuery, extra: Record<string, string | number | undefined> = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...q, ...extra })) {
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
    p.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  return p.toString();
}
// The fingerprint a controller presents, checked against the one the agent of its carrier reads on the host (homelab#300).
// agent: the same, nobody in between swapped it; mismatch: another one (agentFingerprint), never pinned; network: nothing
// to compare it to (equipment, agent too old or offline, or its read failed: agentError), the admin compares it.
export interface PresentedFingerprint {
  fingerprint: string;
  source: 'agent' | 'network' | 'mismatch';
  agentFingerprint?: string;
  agentError?: string;
}

// what a test answers: detail, what the service said; fingerprint (Omada), the one its certificate presents when it was
// refused, with its source (to pin it or not)
export interface HubRoleTest extends Partial<PresentedFingerprint> {
  ok: boolean;
  error?: string;
  detail?: string;
  anonymous?: boolean; // broker: also accepts connections without an account
  // broker, for information: whether the hub can run its accounts (dynamic-security), managed: it does
  dynsec?: { state: MqttSecurity['state']; version?: string; reason?: string; managed: boolean };
  // broker whose accounts the hub runs: the account typed is made (or its password changed) when the role is saved
  pending?: boolean;
  // log server: the ports it receives syslog on, read on it (its flags)
  syslog?: { tcp: number[]; udp: number[] };
}

export const api = {
  authStatus: () => request<AuthStatus>('GET', '/api/auth/status'),
  login: (username: string, password: string) =>
    request<Me | PasskeyChallenge>('POST', '/api/auth/login', { username, password }),
  loginPasskey: (ticket: string, response: AuthenticationResponseJSON) =>
    request<Me>('POST', '/api/auth/login/passkey', { ticket, response }),
  logout: () => request('POST', '/api/auth/logout'),
  changePassword: (currentPassword: string | undefined, newPassword: string) =>
    request('POST', '/api/account/password', { currentPassword, newPassword }),
  mySessions: () => request<AccountSession[]>('GET', '/api/account/sessions'),
  myPasskeys: () => request<Passkey[]>('GET', '/api/account/passkeys'),
  passkeyOptions: () => request<PublicKeyCredentialCreationOptionsJSON>('POST', '/api/account/passkeys/options'),
  addPasskey: (name: string, response: RegistrationResponseJSON) => request<Passkey>('POST', '/api/account/passkeys', { name, response }),
  removePasskey: (id: string) => request<void>('DELETE', `/api/account/passkeys/${id}`),
  disableMyMfa: () => request<void>('DELETE', '/api/account/passkeys'),
  reauthOptions: () => request<PasskeyChallenge['passkey']>('POST', '/api/account/reauth/options'),
  reauth: (ticket: string, response: AuthenticationResponseJSON) => request<void>('POST', '/api/account/reauth', { ticket, response }),
  revokeMySession: (id: string) => request<void>('DELETE', `/api/account/sessions/${encodeURIComponent(id)}`),

  users: () => request<Account[]>('GET', '/api/users'),
  createUser: (username: string, displayName: string, profile: Profile, noPassword = false) =>
    request<AccountSecret>('POST', '/api/users', { username, displayName, profile, noPassword }),
  updateUser: (id: string, patch: { username?: string; displayName?: string; profile?: Profile }) =>
    request<Account>('PATCH', `/api/users/${id}`, patch),
  deleteUser: (id: string) => request<void>('DELETE', `/api/users/${id}`),
  resetPassword: (id: string) => request<AccountSecret>('POST', `/api/users/${id}/reset-password`),
  createApiKey: (id: string, name: string) => request<AccountSecret>('POST', `/api/users/${id}/api-keys`, { name }),
  revokeApiKey: (id: string, keyId: string) => request<void>('DELETE', `/api/users/${id}/api-keys/${keyId}`),
  revokeSessions: (id: string) => request<void>('DELETE', `/api/users/${id}/sessions`),
  userSessions: (id: string) => request<AccountSession[]>('GET', `/api/users/${id}/sessions`),
  revokeUserSession: (id: string, sessionId: string) => request<void>('DELETE', `/api/users/${id}/sessions/${encodeURIComponent(sessionId)}`),
  userPasskeys: (id: string) => request<Passkey[]>('GET', `/api/users/${id}/passkeys`),
  resetUserPasskeys: (id: string) => request<void>('DELETE', `/api/users/${id}/passkeys`),
  audit: (q: AuditQuery) => {
    const p = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => e[1] !== undefined));
    return request<{ entries: AuditEntry[]; next: string | null }>('GET', `/api/audit${p.size ? `?${p}` : ''}`);
  },
  auditActors: () => request<{ actors: string[] }>('GET', '/api/audit/actors'),

  hosts: () => request<Host[]>('GET', '/api/hosts'),
  createHost: (h: { name: string; siteId: string; tags: string[]; roaming: boolean; critical?: boolean; accessNetwork: AccessNetwork }) =>
    request<{ host: Host } & InstallInfo>('POST', '/api/hosts', h),
  // siteId '': no site
  updateHost: (id: string, patch: { name?: string; siteId?: string; tags?: string[]; roaming?: boolean; critical?: boolean; autoSecurityUpdates?: boolean }) => request<Host>('PATCH', `/api/hosts/${id}`, patch),
  // a body only when its PBS token could not be revoked
  deleteHost: (id: string, stopOffsite = false) =>
    request<{ tokenNotRevoked: string; reason: string } | undefined>('DELETE', `/api/hosts/${id}${stopOffsite ? '?stopOffsite=true' : ''}`),
  enrollHost: (id: string) => request<InstallInfo>('POST', `/api/hosts/${id}/enroll`),
  revokeHost: (id: string) => request<Host>('POST', `/api/hosts/${id}/revoke`),
  renewHostCert: (id: string) => request<{ notAfter: string }>('POST', `/api/hosts/${id}/cert-renew`),

  // the home-assistant roles (homelab#361)
  homeAssistant: (id: string) => request<HomeAssistantSettings>('GET', `/api/settings/homeassistant/${encodeURIComponent(id)}`),
  declareHomeAssistant: (s: HomeAssistantInput) => request<HomeAssistantSettings>('POST', '/api/settings/homeassistant', s),
  saveHomeAssistant: (id: string, s: HomeAssistantInput) => request<HomeAssistantSettings>('PUT', `/api/settings/homeassistant/${encodeURIComponent(id)}`, s),
  deleteHomeAssistant: (id: string) => request<void>('DELETE', `/api/settings/homeassistant/${encodeURIComponent(id)}`),
  testHomeAssistant: (brokerId: string) => request<{ ok: boolean; error?: string }>('POST', '/api/settings/homeassistant/test', { brokerId }),
  republishHomeAssistant: (id: string) => request<{ ok: boolean }>('POST', `/api/settings/homeassistant/${encodeURIComponent(id)}/republish`),
  // devices and entities a publication would create (publication: the one being edited, the saved one otherwise)
  previewHomeAssistant: (id: string, body: { publication?: HaPublication; groupBySite?: boolean }) =>
    request<HaPreview>('POST', `/api/settings/homeassistant/${encodeURIComponent(id)}/preview`, body),

  agentSettings: () => request<AgentSettings>('GET', '/api/settings/agents'),
  saveAgentSettings: (patch: Partial<Pick<AgentSettings, 'autoUpdate' | 'hubUrl' | 'checkIntervalHours' | 'agentPort' | 'tailscaleHub' | 'publication'>>) =>
    request<AgentSettings>('PUT', '/api/settings/agents', patch),

  jobs: (limit = 100) => request<Job[]>('GET', `/api/jobs?limit=${limit}`),
  hostJobs: (id: string) => request<Job[]>('GET', `/api/hosts/${id}/jobs`),
  probeDays: () => request<{ days: ProbeDay[] }>('GET', '/api/probes/days'),
  probeRecent: () => request<{ measures: ProbeMeasure[] }>('GET', '/api/probes/recent'),
  allProbes: () => request<{ probes: Probe[] }>('GET', '/api/probes'),
  probes: (kind: ProbeSubjectKind, id: string) => request<{ probes: Probe[] }>('GET', `/api/${kind}s/${id}/probes`),
  createProbe: (kind: ProbeSubjectKind, id: string, p: ProbeInput) => request<Probe>('POST', `/api/${kind}s/${id}/probes`, p),
  updateProbe: (id: string, p: ProbeInput) => request<Probe>('PUT', `/api/probes/${id}`, p),
  deleteProbe: (id: string) => request<void>('DELETE', `/api/probes/${id}`),
  testProbe: (target: ProbeTarget, timeoutSec: number, sourceHostId?: string) => request<ProbeMeasure>('POST', '/api/probes/test', { target, timeoutSec, ...(sourceHostId ? { sourceHostId } : {}) }),
  mqttBrokers: () => request<{ brokers: MqttBrokerView[] }>('GET', '/api/settings/mqtt-brokers'),
  // roles of the hub (hub/src/routes/roles.ts)
  roles: () => request<{ roles: HubRole[] }>('GET', '/api/roles'),
  createRole: (r: HubRoleInput) => request<{ id: string }>('POST', '/api/roles', r),
  updateRole: (id: string, r: Pick<HubRoleInput, 'carrier' | 'name' | 'config'>) => request<{ id: string }>('PUT', `/api/roles/${id}`, r),
  deleteRole: (id: string) => request<void>('DELETE', `/api/roles/${id}`),
  roleFingerprint: (url: string, carrier: HubRoleCarrier | null) => request<PresentedFingerprint>('POST', '/api/roles/fingerprint', { url, ...(carrier ? { carrier } : {}) }),
  roleProbe: (url: string, fingerprint: string, carrier: HubRoleCarrier | null) =>
    request<HubRoleTest>('POST', '/api/roles/probe', { url, fingerprint, ...(carrier ? { carrier } : {}) }),
  mqttAccounts: (roleId: string) => request<{ accounts: MqttAccount[]; refused: MqttRefused[]; anonymous: MqttAnonymous[]; anonymousAllowed: boolean | null; anonymousAccepted: boolean | null }>('GET', `/api/roles/${roleId}/mqtt-accounts`),
  createMqttAccount: (roleId: string, username: string, password?: string, clientId?: string) =>
    request<{ username: string; password: string }>('POST', `/api/roles/${roleId}/mqtt-accounts`, { username, ...(password ? { password } : {}), ...(clientId ? { clientId } : {}) }),
  setMqttAccountPassword: (roleId: string, username: string, password?: string) =>
    request<{ username: string; password: string }>('PUT', `/api/roles/${roleId}/mqtt-accounts/${encodeURIComponent(username)}`, password ? { password } : {}),
  setMqttAccountSys: (roleId: string, username: string, enabled: boolean) =>
    request<{ username: string; sys: boolean }>('PUT', `/api/roles/${roleId}/mqtt-accounts/${encodeURIComponent(username)}/sys`, { enabled }),
  deleteMqttAccount: (roleId: string, username: string) => request<{ ok: true }>('DELETE', `/api/roles/${roleId}/mqtt-accounts/${encodeURIComponent(username)}`),
  mqttAnonymous: (roleId: string) => request<MqttAnonymousState>('GET', `/api/roles/${roleId}/mqtt-anonymous`),
  setMqttAnonymous: (roleId: string, allowed: boolean) => request<MqttAnonymousState>('PUT', `/api/roles/${roleId}/mqtt-anonymous`, { allowed }),
  clearMqttRefused: (roleId: string) => request<{ cleared: number }>('DELETE', `/api/roles/${roleId}/mqtt-refused`),
  forgetMqttRefused: (roleId: string, clientId: string) => request<{ ok: boolean }>('DELETE', `/api/roles/${roleId}/mqtt-refused/${encodeURIComponent(clientId)}`),
  forgetMqttAnonymous: (roleId: string, clientId: string) => request<{ ok: boolean }>('DELETE', `/api/roles/${roleId}/mqtt-anonymous/${encodeURIComponent(clientId)}`),
  mqttSecurity: (roleId: string) => request<MqttSecurityView>('GET', `/api/roles/${roleId}/mqtt-security`),
  enableMqttSecurity: (roleId: string) => request<{ port: number; notAfter: string }>('POST', `/api/roles/${roleId}/mqtt-security/enable`),
  resetMqttSecurity: (roleId: string) => request<{ ok: true }>('POST', `/api/roles/${roleId}/mqtt-security/reset`),
  testRole: (r: Omit<HubRoleInput, 'name'> & { roleId?: string }) => request<HubRoleTest>('POST', '/api/roles/test', r),
  // the sites of an Omada controller the application sees (the stored secret when none is typed)
  omadaSites: (r: { carrier: HubRoleCarrier; config: { url: string; fingerprint: string; clientId: string; clientSecret?: string }; roleId?: string }) =>
    request<HubRoleTest & { sites?: { id: string; name: string }[] }>('POST', '/api/roles/omada-sites', r),
  testLogReception: (r: { carrier: HubRoleCarrier; config: Extract<HubRoleInput, { type: 'log-server' }>['config']; roleId?: string }) => request<HubRoleTest>('POST', '/api/roles/log-reception', r),
  // journals of the hosts (admins and operators)
  logs: (q: LogQuery, limit: number, before?: string) => request<{ role: string; rows: LogRow[]; more: boolean }>('GET', `/api/logs?${logParams(q, { limit, before })}`),
  logHits: (q: LogQuery) => request<LogHits>('GET', `/api/logs/hits?${logParams(q)}`),
  logMatrix: (q: LogQuery) => request<LogMatrix>('GET', `/api/logs/matrix?${logParams(q)}`),
  logFields: (field: 'app' | 'facility', q: LogQuery) => request<{ values: { value: string; hits: number }[] }>('GET', `/api/logs/fields?${logParams(q, { field })}`),
  logSources: (q: LogQuery) => request<{ role: string; sources: LogSource[] }>('GET', `/api/logs/sources?${logParams(q)}`),
  logHosts: (role: string) => request<LogHosts>('GET', `/api/settings/logs/${encodeURIComponent(role)}/hosts`),
  addLogHost: (role: string, hostId: string) => request<{ jobId: string }>('POST', `/api/settings/logs/${encodeURIComponent(role)}/hosts`, { hostId }),
  // journals of the containers of a host, to its log server (homelab#347); recreate: stacks created again in the same job
  setDockerLogs: (hostId: string, enabled: boolean, recreate: string[] = [], ignore: string[] = []) =>
    request<{ jobId: string }>('PUT', `/api/hosts/${hostId}/docker-logs`, { enabled, ...(recreate.length ? { recreate } : {}), ...(ignore.length ? { ignore } : {}) }),
  setStackLogFollow: (hostId: string, stack: string, follow: boolean) =>
    request<Host>('PUT', `/api/hosts/${hostId}/stacks/${encodeURIComponent(stack)}/log-follow`, { follow }),
  removeLogHost: (role: string, hostId: string) => request<{ jobId: string | null; applied: boolean }>('DELETE', `/api/settings/logs/${encodeURIComponent(role)}/hosts/${hostId}`),
  logCutoffs: (role?: string) => request<{ cutoffs: LogCutoff[] }>('GET', `/api/logs/cutoffs?${logParams({ role })}`),
  logCutoffPreview: (sel: LogSelection) => request<{ cutoffs: LogCutoff[]; hosts: { hostname: string; count: number }[] }>('GET', `/api/logs/cutoffs?${logParams(sel, { preview: 'true' })}`),
  maskLogs: (sel: LogSelection) => request<{ cutoffs: LogCutoff[] }>('PUT', '/api/logs/cutoffs', { ...sel, host: sel.host?.join(','), hostname: sel.hostname?.join(','), site: sel.site?.join(',') }),
  unmaskLogs: (sel: LogSelection) => request<{ cutoffs: LogCutoff[] }>('DELETE', `/api/logs/cutoffs?${logParams(sel)}`),
  logContext: (role: string | undefined, hostname: string, time: string, showMasked?: boolean, showIgnored?: boolean) => request<{ rows: LogRow[] }>('GET', `/api/logs/context?${logParams({ role, showMasked, showIgnored }, { hostname, time })}`),
  logIgnoreRules: (q: Pick<LogQuery, 'role' | 'from' | 'to'>) => request<{ rules: LogIgnoreRule[]; countError: string | null }>('GET', `/api/logs/ignore-rules?${logParams(q)}`),
  previewLogIgnore: (r: Pick<LogIgnoreRuleInput, 'pattern' | 'regex' | 'hostnames' | 'apps'> & Pick<LogQuery, 'role' | 'from' | 'to'>) => request<{ count: number; rows: LogRow[] }>('POST', '/api/logs/ignore-rules/preview', r),
  createLogIgnore: (r: LogIgnoreRuleInput & { role?: string }) => request<LogIgnoreRule>('POST', '/api/logs/ignore-rules', r),
  updateLogIgnore: (id: string, r: LogIgnoreRuleInput & { role?: string }) => request<LogIgnoreRule>('PUT', `/api/logs/ignore-rules/${id}`, r),
  deleteLogIgnore: (id: string) => request<{ ok: boolean }>('DELETE', `/api/logs/ignore-rules/${id}`),
  hostAlerts: (id: string) => request<{ days: HostAlertDay[] }>('GET', `/api/hosts/${id}/alerts`),
  equipments: () => request<{ equipments: Equipment[] }>('GET', '/api/equipments'),
  createEquipment: (e: EquipmentInput) => request<Equipment>('POST', '/api/equipments', e),
  updateEquipment: (id: string, e: EquipmentInput) => request<Equipment>('PATCH', `/api/equipments/${id}`, e),
  deleteEquipment: (id: string) => request<void>('DELETE', `/api/equipments/${id}`),
  // bulk: the ones that cannot go (they carry a role) are in skipped, the others are deleted
  deleteEquipments: (ids: string[]) => request<{ deleted: number; skipped: { id: string; name: string | null; error: string }[] }>('POST', '/api/equipments/delete', { ids }),
  equipmentMetrics: (id: string) => request<{ samples: { sampledAt: string; cpu?: number; mem?: number }[]; warning: number; alert: number }>('GET', `/api/equipments/${id}/metrics`),
  equipmentAlerts: (id: string) => request<{ days: HostAlertDay[] }>('GET', `/api/equipments/${id}/alerts`),
  hostHealth:  (id: string, hours = 1) => request<{ samples: { category: 'system' | 'disks' | 'smart' | 'raid'; sampledAt: string; report: HealthSystem | HealthDisks | HealthSmart | HealthRaid }[] }>('GET', `/api/hosts/${id}/health?hours=${hours}`),
  saveHostSmartDevices: (id: string, devices: string[]) => request<{ devices: string[] }>('PUT', `/api/hosts/${id}/health/smart`, { devices }),
  silenceHealthAlerts: (id: string, keys: string[], silenced: boolean) => request<{ healthSilenced: { key: string; level: 'warn' | 'alert' }[] }>('PUT', `/api/hosts/${id}/health/silenced`, { keys, silenced }),
  hostSmartCandidates: (id: string) => request<{ candidates: SmartCandidate[] }>('GET', `/api/hosts/${id}/health/smart/candidates`),
  securityHealth: () => request<SecurityHealth>('GET', '/api/settings/security'),
  healthSettings: () => request<HealthSettings>('GET', '/api/settings/health'),
  saveHealthSettings: (s: Omit<HealthSettings, 'retentionHours'>) => request<HealthSettings>('PUT', '/api/settings/health', s),
  hostHealthOverrides: (id: string) => request<HealthOverridesResponse>('GET', `/api/hosts/${id}/health/overrides`),
  saveHostHealthOverrides: (id: string, overrides: HealthOverrides) => request<HealthOverridesResponse>('PUT', `/api/hosts/${id}/health/overrides`, overrides),
  resetHostHealthOverrides: (id: string) => request<HealthOverridesResponse>('DELETE', `/api/hosts/${id}/health/overrides`),
  healthOverview: () => request<{ hosts: HealthOverviewHost[] }>('GET', '/api/health/overview'),
  disks: () => request<DisksInventory>('GET', '/api/disks'),
  alerts: () => request<{ days: (HostAlertDay & { hostId: string })[]; equipmentDays: (HostAlertDay & { equipmentId: string })[] }>('GET', '/api/alerts'),
  status: () => request<StatusView>('GET', '/api/status'),
  sites: () => request<{ sites: SiteConfig[] }>('GET', '/api/sites'),
  // a new site has no id yet
  saveSites: (sites: (Omit<SiteConfig, 'id'> & { id?: string })[]) => request<{ sites: SiteConfig[] }>('PUT', '/api/settings/sites', { sites }),
  tags: () => request<{ tags: TagConfig[] }>('GET', '/api/tags'),
  createTag: (name: string, color: TagColor) => request<TagConfig>('POST', '/api/tags', { name, color }),
  updateTag: (id: string, patch: { name?: string; color?: TagColor }) => request<TagConfig>('PATCH', `/api/tags/${id}`, patch),
  deleteTag: (id: string) => request<void>('DELETE', `/api/tags/${id}`),
  dockerUpdate: (targets: { hostId: string; stack: string }[]) => request<Job[]>('POST', '/api/jobs/docker-update', { targets }),
  job: (id: string) => request<Job>('GET', `/api/jobs/${id}`),
  deleteJob: (id: string) => request<void>('DELETE', `/api/jobs/${id}`),
  runJob: (hostId: string, action: JobAction, packages?: string[], target?: { stack: string; service?: string } | { sessionId: number }) =>
    request<Job>('POST', `/api/hosts/${hostId}/jobs`, { action, packages, ...target }),

  stackLogs: (hostId: string, stack: string, service: string | undefined, tail: number) =>
    request<{ logs: string }>(
      'GET',
      `/api/hosts/${hostId}/stacks/${encodeURIComponent(stack)}/logs?tail=${tail}${service ? `&service=${encodeURIComponent(service)}` : ''}`,
    ),
  stackCompose: (hostId: string, stack: string) =>
    request<{ files: ComposeFile[] }>('GET', `/api/hosts/${hostId}/stacks/${encodeURIComponent(stack)}/compose`),
  // the agent reads again what it reports on its own (system, APT, Docker, Home Assistant backups, UPS)
  refreshHost: (hostId: string) => request<{ scopes: string[] }>('POST', `/api/hosts/${hostId}/refresh`, {}),
  upsCommand: (hostId: string, command: UpsCommand) => request<{ ok: boolean }>('POST', `/api/hosts/${hostId}/ups/command`, { command }),
  forgetStack: (hostId: string, stack: string) => request<void>('DELETE', `/api/hosts/${hostId}/stacks/${encodeURIComponent(stack)}`),
  setStackManaged: (hostId: string, stack: string, managed: boolean) =>
    request<Host>('PUT', `/api/hosts/${hostId}/stacks/${encodeURIComponent(stack)}/managed`, { managed }),
  backups: () => request<BackupsView>('GET', '/api/backups'),
  backupStats: (days: 30 | 60 | 90 | 180) => request<BackupStatsView>('GET', `/api/backups/stats?days=${days}`),
  backupUsage: () => request<BackupUsageView>('GET', '/api/backups/usage'),
  refreshBackups: () => request<{ ok: boolean }>('POST', '/api/backups/refresh'),
  pbsMount: () => request<PbsMountOverview>('GET', '/api/pbs-mount'),
  pbsMountGroups: (source: PbsMountSource) => request<PbsMountGroup[]>('GET', `/api/pbs-mount/${source}/groups`),
  pbsMountSnapshots: (source: PbsMountSource, group: string) => request<PbsMountSnapshot[]>('GET', `/api/pbs-mount/${source}/snapshots?group=${encodeURIComponent(group)}`),
  pbsMountDestinations: (source: PbsMountSource) => request<PbsMountDestinations>('GET', `/api/pbs-mount/${source}/destinations`),
  mountSnapshot: (m: { source: PbsMountSource; groupId: string; time: number; archive: string; hostId: string }) => request<{ path: string; slow: boolean }>('POST', '/api/pbs-mount', m),
  dbRestoreGroups: (source: PbsMountSource) => request<DbRestoreGroup[]>('GET', `/api/db-restore/${source}/groups`),
  dbRestoreSnapshots: (source: PbsMountSource, group: string) => request<DbRestoreSnapshot[]>('GET', `/api/db-restore/${source}/snapshots?group=${encodeURIComponent(group)}`),
  dbRestoreTargets: (kind: DbKind) => request<DbRestoreTarget[]>('GET', `/api/db-restore/targets?kind=${kind}`),
  dbRestoreCheck: (b: DbRestoreTargetInput & { size?: number }) => request<DbRestoreCheck>('POST', '/api/db-restore/check', b),
  dbRestoreStart: (b: DbRestoreTargetInput & { source: PbsMountSource; groupId: string; time: number; archive: string }) => request<{ jobId: string; status: string }>('POST', '/api/db-restore', b),
  pbsBrowseOpen: (source: PbsMountSource, groupId: string) => request<BrowseOpen>('POST', '/api/pbs-browse', { source, groupId }),
  pbsBrowseList: (session: string, time: number, archive: string, path: string, q: string) =>
    request<BrowseList>('GET', `/api/pbs-browse/${session}/list?${new URLSearchParams({ time: String(time), archive, path, ...(q ? { q } : {}) })}`),
  pbsBrowseCheck: (session: string, time: number, archive: string, paths: string[]) =>
    request<{ missing: string[]; sizes: Record<string, number> }>('POST', `/api/pbs-browse/${session}/check`, { time, archive, paths }),
  pbsBrowseClose: (session: string) => request<void>('DELETE', `/api/pbs-browse/${session}`),
  // the files (one: itself, several: a zip), saved by the browser
  pbsBrowseDownload: async (session: string, time: number, archive: string, paths: string[]) => {
    const res = await fetch(`/api/pbs-browse/${session}/download`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ time, archive, paths }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`, data);
    }
    const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name ? decodeURIComponent(name) : 'sauvegarde';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },
  unmountSnapshot: () => request<{ pending: PbsMount | null }>('POST', '/api/pbs-mount/unmount'),
  setHostBackups: (hostId: string, ids: string[]) => request<BackupGroup[]>('PUT', `/api/hosts/${hostId}/backups`, { ids }),
  updateBackup: (id: string, patch: { hostId?: string | null; staleHours?: number | null }) =>
    request<BackupGroup>('PATCH', `/api/backups/${encodeURIComponent(id)}`, patch),
  forgetBackup: (id: string) => request<void>('DELETE', `/api/backups/${encodeURIComponent(id)}`),
  pbsChanges: () => request<PbsChanges>('GET', '/api/backups/changes'),
  applyPbsChanges: (b: PbsChangesApply) => request<PbsChangesReport>('POST', '/api/backups/changes', b),
  resolvePbsServerChange: (sameServer: boolean) => request<PbsServerReport>('POST', '/api/settings/pbs/server-change', { sameServer }),
  pbsSettings: () => request<PbsSettings>('GET', '/api/settings/pbs'),
  savePbsSettings: (s: PbsSettingsInput) => request<PbsSettings>('PUT', '/api/settings/pbs', s),
  testPbsSettings: (s: PbsSettingsInput) => request<PbsTestResult>('POST', '/api/settings/pbs/test', s),
  pbsDisconnectPreview: () => request<PbsDisconnectPreview>('GET', '/api/settings/pbs/disconnect'),
  disconnectPbs: () => request<DisconnectReport>('POST', '/api/settings/pbs/disconnect'),
  disconnectPbsRemote: () => request<DisconnectReport>('POST', '/api/settings/pbs-remote/disconnect'),
  pbsRemoteSettings: () => request<PbsRemoteSettings>('GET', '/api/settings/pbs-remote'),
  savePbsRemoteSettings: (s: PbsRemoteInput) => request<PbsRemoteSettings>('PUT', '/api/settings/pbs-remote', s),
  testPbsRemoteSettings: (s: PbsRemoteInput) => request<PbsTestResult & { namespaces?: string[] }>('POST', '/api/settings/pbs-remote/test', s),
  createPbsRemoteToken: (agent: PbsAgentLink, tokenId: string, store: string) =>
    request<PbsTokenOutcome & { settings: PbsRemoteSettings }>('POST', '/api/settings/pbs-remote/token', { agent, tokenId, store }),
  createPbsReaderToken: (tokenId: string) => request<PbsTokenOutcome & { settings: PbsRemoteSettings }>('POST', '/api/settings/pbs-remote/reader-token', { tokenId }),
  setBackupOffsite: (id: string, o: BackupOffsiteInput) => request<BackupGroup>('PUT', `/api/backups/${encodeURIComponent(id)}/offsite`, o),
  runBackupOffsite: (id: string) => request<{ ok: boolean; upid: string; jobId: string | null }>('POST', `/api/backups/${encodeURIComponent(id)}/offsite/run`),
  checkBackupOffsite: (id: string) => request<OffsiteCheck>('GET', `/api/backups/${encodeURIComponent(id)}/offsite/check`),
  detectPbs: (hostId: string) => request<PbsDetected>('POST', '/api/settings/pbs/detect', { hostId }),
  createPbsToken: (agent: PbsAgentLink, tokenId: string) => request<PbsTokenOutcome & { settings: PbsSettings }>('POST', '/api/settings/pbs/token', { agent, tokenId }),
  hostBackupJobs: (hostId: string) => request<HostBackupJobs>('GET', `/api/hosts/${hostId}/backup-jobs`),
  createBackupJob: (hostId: string, j: BackupJobInput) => request<BackupJob>('POST', `/api/hosts/${hostId}/backup-jobs`, j),
  checkBackupDatabase: (hostId: string, kind: DatabaseKind, database: DatabaseDump) =>
    request<DatabaseCheck>('POST', `/api/hosts/${hostId}/backup-database-check`, { kind, database }),
  estimateBackup: (hostId: string, archives: BackupArchive[], excludes: string[]) =>
    request<BackupEstimate[]>('POST', `/api/hosts/${hostId}/backup-estimate`, { archives, excludes }),
  updateBackupJob: (id: string, j: BackupJobInput) => request<BackupJob>('PUT', `/api/backup-jobs/${id}`, j),
  deleteBackupJob: (id: string) => request<void>('DELETE', `/api/backup-jobs/${id}`),
  discoverNextcloud: (hostId: string, workDir?: string) => request<NextcloudDiscovery>('POST', `/api/hosts/${hostId}/nextcloud/discover`, workDir ? { workDir } : {}),
  saveNextcloud: (hostId: string, s: NextcloudSettings) => request<{ created: number; updated: number; removed: number }>('PUT', `/api/hosts/${hostId}/nextcloud`, s),
  deleteNextcloud: (hostId: string) => request<{ removed: number }>('DELETE', `/api/hosts/${hostId}/nextcloud`),
  installBackupClient: (hostId: string, method: 'apt' | 'docker') => request<Job>('POST', `/api/hosts/${hostId}/backup-client`, { method }),
  setBackupClientPath: (hostId: string, path: string) => request<Host>('PUT', `/api/hosts/${hostId}/backup-client-path`, { path }),
  runBackupJob: (id: string) => request<Job>('POST', `/api/backup-jobs/${id}/run`),
  restoreCachedJob: (hostId: string, jobId: string, j?: BackupJobInput) =>
    request<BackupJob>(j ? 'PUT' : 'POST', `/api/hosts/${hostId}/backup-cache/jobs/${jobId}`, j),
  dropCachedJob: (hostId: string, jobId: string) => request<void>('DELETE', `/api/hosts/${hostId}/backup-cache/jobs/${jobId}`),
  dropCachedNextcloud: (hostId: string) => request<void>('DELETE', `/api/hosts/${hostId}/backup-cache/nextcloud`),
  createPbsCredential: (hostId: string, tokenId: string) => request<PbsTokenOutcome & { tokenId: string }>('POST', `/api/hosts/${hostId}/pbs-credential`, { tokenId }),
  rotatePbsCredential: (hostId: string) => request<{ ok: true; tokenId: string }>('POST', `/api/hosts/${hostId}/pbs-credential/rotate`),
  // hostIds: a selection of the list of the hosts (default: every host holding a token)
  pbsRotatePreview: (hostIds?: string[]) =>
    request<{ hosts: PbsRotateTarget[] }>('GET', `/api/settings/pbs/rotate${hostIds ? `?hostIds=${hostIds.map(encodeURIComponent).join(',')}` : ''}`),
  rotatePbsCredentials: (hostIds?: string[]) => request<PbsRotateReport>('POST', '/api/settings/pbs/rotate', hostIds ? { hostIds } : {}),
  pveSettings: () => request<{ clusters: PveCluster[] }>('GET', '/api/settings/pve'),
  omadaInventory: () => request<{ controllers: OmadaController[] }>('GET', '/api/settings/omada'),
  pollOmada: () => request<{ ok: true }>('POST', '/api/settings/omada/poll'),
  vpnProbe: (id: string) => request<VpnProbeDetail>('GET', `/api/settings/omada/vpn-probes/${id}`),
  setVpnProbe: (id: string, b: { sourceHostId: string; host: string }) => request<{ ok: true }>('PUT', `/api/settings/omada/vpn-probes/${id}`, b),
  testVpnProbe: (id: string, b: { sourceHostId: string; host: string }) => request<ProbeMeasure>('POST', `/api/settings/omada/vpn-probes/${id}/test`, b),
  esphomeSettings: () => request<EsphomeSettings>('GET', '/api/settings/esphome'),
  declareEsphome: (r: EsphomeRoleInput) => request<{ id: string }>('POST', '/api/settings/esphome', r),
  saveEsphome: (id: string, r: EsphomeRoleInput) => request<{ id: string }>('PUT', `/api/settings/esphome/${encodeURIComponent(id)}`, r),
  setEsphomeLevel: (key: string, level: string) => request<{ key: string; level: string }>('PUT', '/api/settings/esphome/level', { key, level }),
  setEsphomeLogs: (key: string, enabled: boolean) => request<{ key: string; logs: boolean }>('PUT', '/api/settings/esphome/logs', { key, enabled }),
  testEsphomeBroker: (brokerId: string) => request<{ ok: boolean; error?: string }>('POST', '/api/settings/esphome/test', { brokerId }),
  deleteEsphome: (id: string) => request<void>('DELETE', `/api/settings/esphome/${encodeURIComponent(id)}`),
  // the equipment of an ESP (made, or a manual one linked: equipmentId) and the ones of the sub-devices chosen
  createEsphomeEquipments: (b: { key: string; name?: string; equipmentId?: string; devices: string[] }) =>
    request<{ id: string; linked: boolean; created: number }>('POST', '/api/settings/esphome/equipments', b),
  linkOmadaDevice: (controller: string, mac: string, opts: { equipmentId?: string; name?: string } = {}) => request<{ id: string }>('POST', `/api/settings/omada/${controller}/link`, { mac, ...opts }),
  pveInventory: () => request<{ clusters: PveInventory[] }>('GET', '/api/settings/pve/inventory'),
  installPveAgents: (cluster: string, vmids: number[], dryRun: boolean, nodes: string[] = []) =>
    request<{ dryRun: boolean; targets: PveInstallTarget[] }>('POST', '/api/settings/pve/install', { cluster, vmids, nodes, dryRun }),
  restorePveLink: (hostId: string) => request<void>('POST', `/api/hosts/${hostId}/pve/restore`),
  forgetPveLink: (hostId: string) => request<void>('DELETE', `/api/hosts/${hostId}/pve/lost`),
  savePveCluster: (id: string, c: PveClusterInput) => request<PveCluster>('PUT', `/api/settings/pve/clusters/${encodeURIComponent(id)}`, c),
  deletePveCluster: (id: string) => request<{ revoked: string | null; userDeleted: boolean }>('DELETE', `/api/settings/pve/clusters/${encodeURIComponent(id)}`),
  testPveCluster: (id: string, c: PveClusterInput) =>
    request<{ ok: boolean; error?: string; cluster?: string | null; nodes?: string[]; jobs?: number }>('POST', `/api/settings/pve/clusters/${encodeURIComponent(id)}/test`, c),
  detectPve: (hostId: string) => request<PveDetected>('POST', '/api/settings/pve/detect', { hostId }),
  createPveToken: (id: string, b: { hostId: string; tokenId: string; name: string; url: string; fingerprint: string }) =>
    request<PbsTokenOutcome & { cluster: PveCluster }>('POST', `/api/settings/pve/clusters/${encodeURIComponent(id)}/token`, b),
  runBulk: (hostIds: string[], action: JobAction, options?: SetupOption[], securityOnly?: boolean) =>
    request<Job[]>('POST', '/api/jobs/bulk', { hostIds, action, options, securityOnly }),

  setupProfile: () => request<SetupProfile>('GET', '/api/settings/setup'),
  saveSetupProfile: (p: SetupProfile) => request<SetupProfile>('PUT', '/api/settings/setup', p),
  applyAccess: () => request<{ started: number; offline: string[] }>('POST', '/api/settings/access/apply'),
  setupStandard: () => request<{ autoApply: boolean; options: SetupOptions }>('GET', '/api/setup'),
  saveHostSetup: (hostId: string, overrides: SetupOverrides) => request<Host>('PUT', `/api/hosts/${hostId}/setup`, { overrides }),
  applySetup: (hostId: string) => request<Job>('POST', `/api/hosts/${hostId}/jobs`, { action: 'setup_apply' }),
  ackAccessKey: (hostId: string, account: string, fingerprint: string, acknowledged: boolean) =>
    request<Host>('PUT', `/api/hosts/${hostId}/access-keys/ack`, { account, fingerprint, acknowledged }),
  checkSetup: (hostId: string) => request<Host>('POST', `/api/hosts/${hostId}/setup/check`),
};
