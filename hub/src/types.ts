import type { ObjectId } from 'mongodb';
import type { SessionReport } from './sessions.js';
import type { UpsReport } from './ups.js';
import type { PendingImage, PendingPackage, UpdatePublication } from './updateWaves.js';

export interface Package {
  name: string;
  current: string;
  candidate: string;
  repo: string;
  security: boolean;
  // added by the hub: the upgrade will require a reboot
  reboot?: boolean;
}

export interface InstalledPackage {
  name: string;
  from: string;
  to: string;
  at: number; // unix ms
}

export interface AptReport {
  checkedAt: number;
  listsUpdatedAt: number;
  upgradable: Package[];
  held: string[];
  rebootRequired: boolean;
  rebootPkgs: string[];
  // absent with agents older than 0.1.1
  autoremovable?: string[];
  // upgradable packages the regular upgrade keeps back, and what apt full-upgrade would remove (agents with apt_full_upgrade)
  keptBack?: string[];
  fullUpgradeRemoves?: string[];
  // automatic security updates (agent capability apt_auto): real state, and what unattended-upgrade installed
  auto?: AptAuto;
  autoInstalled?: AutoInstalled[];
}

// unattended-upgrades on the host, whoever configured it
export interface AptAuto {
  package: boolean;
  enabled: boolean; // runs every day
  managed: boolean; // the file of Homelab Manager is there
}

// a package upgraded (from set) or installed by unattended-upgrade, at: start of the run (ms)
export interface AutoInstalled {
  name: string;
  from?: string;
  to: string;
  at: number;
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
  // MAC addresses of the network interfaces (agents >= 0.2): link with a Proxmox VE guest
  macs?: string[] | null;
  // Home Assistant OS (agents >= 1.2.1): installed and latest versions read from the Supervisor
  haos?: { os?: HaosUpdate; core?: HaosUpdate };
}

export interface HaosUpdate {
  current: string;
  latest: string;
  available: boolean;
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
  // usable CPUs (cgroup quota applied, may be fractional); absent from older agents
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
  // asleep when read: the values are the last ones known
  standby?: boolean;
  error?: string;
  // identity of the disk (agents >= this version): capacity, ATA / NVMe / SCSI, rotation (0: solid state), hours powered
  sizeBytes?: number;
  protocol?: string;
  rotationRate?: number;
  powerOnHours?: number;
}

export interface HealthSmart {
  checkedAt: number;
  disks: HealthSmartDisk[];
}

export interface HealthRaidMember {
  device: string;
  state: string; // in_sync, faulty, spare... (comma-separated md flags)
  slot?: number; // none for a spare or a failed member
  errors: number; // read errors md corrected, never reset
}

// Linux software RAID (mdadm), read from /sys/block/mdX/md
export interface HealthRaidArray {
  name: string;
  level: string;
  state: string; // array_state: clean, active, inactive, read-auto...
  raidDisks: number;
  degraded: number;
  syncAction: string; // idle, check, repair, resync, recover, reshape, frozen
  syncPercent?: number;
  mismatchCount: number;
  members: HealthRaidMember[];
}

// Unraid array slot or pool device (emhttp disks.ini); empty slots are left out by the agent
export interface HealthUnraidDisk {
  name: string; // parity, disk1, speed2...
  type: string; // Parity, Data, Cache
  device?: string;
  status: string; // DISK_OK, DISK_DSBL, DISK_INVALID...
  errors: number; // md driver errors since the array started
  fsErrors?: number; // btrfs device stats of a pool device, never reset
}

export interface HealthUnraidPool {
  name: string;
  fsType: string;
  profile?: string;
  devices: number;
  devicesExpected: number;
  health?: string; // zpool health
  disks: HealthUnraidDisk[];
}

export interface HealthUnraid {
  state: string; // mdState: STARTED, STOPPED...
  syncAction?: string; // while a sync runs: "check P", "recon D5", "clear"...
  syncPercent?: number;
  lastCheck?: { startedAt: number; finishedAt?: number; errors: number; exit: number };
  disks: HealthUnraidDisk[];
  pools: HealthUnraidPool[];
}

// Ceph cluster as one of its nodes sees it, with the OSDs that node hosts
export interface HealthCeph {
  fsid?: string;
  status?: string; // HEALTH_OK, HEALTH_WARN, HEALTH_ERR
  error?: string; // ceph did not answer
  checks: { code: string; severity: string; message: string; detail: string[]; muted: boolean }[];
  osdsTotal: number;
  osdsUp: number;
  osdsIn: number;
  pgs: number;
  pgsClean: number;
  usedBytes: number;
  totalBytes: number;
  // devices: the disks the OSD lives on (ceph osd metadata), absent with older agents
  osds: { id: number; name: string; up: boolean; in: boolean; devices?: string[] }[];
}

export interface HealthRaid {
  checkedAt: number;
  arrays: HealthRaidArray[];
  unraid?: HealthUnraid;
  ceph?: HealthCeph;
}

export interface HealthSnapshot {
  system?: HealthSystem;
  disks?: HealthDisks;
  smart?: HealthSmart;
  raid?: HealthRaid;
  alerts?: { key: string; label: string; level: 'warn' | 'alert'; reason: string }[];
  // volume alerts lifted lately (health.ts nextRearm), to not raise them again before diskRearmMinutes
  rearm?: { key: string; level: 'warn' | 'alert'; at: number }[];
}

export interface HealthMetricDoc {
  _id?: ObjectId;
  hostId: ObjectId;
  category: 'system' | 'disks' | 'smart' | 'raid';
  sampledAt: Date;
  report: HealthSystem | HealthDisks | HealthSmart | HealthRaid;
}

export interface HealthSettings {
  _id: 'health';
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
  // Unix load: thresholds apply to load5 / cpuCount
  loadWarningThreshold: number;
  loadAlertThreshold: number;
  loadSustainedMinutes: number;
  // volumes: delay after an alert is lifted during which the same level (or a lower one) is not raised again, 0 = none
  diskRearmMinutes: number;
}

// Per-host overrides of the global thresholds: only the fields set here differ, the others follow the global values.
export const HEALTH_OVERRIDE_NUMBER_KEYS = [
  'cpuWarningThreshold', 'cpuAlertThreshold', 'memoryWarningThreshold', 'memoryAlertThreshold',
  'diskWarningThreshold', 'diskAlertThreshold', 'smartTemperatureWarningThreshold', 'smartTemperatureAlertThreshold',
  'smartWearWarningThreshold', 'smartWearAlertThreshold', 'systemSustainedMinutes', 'smartSustainedMinutes',
  'loadWarningThreshold', 'loadAlertThreshold', 'loadSustainedMinutes', 'diskRearmMinutes',
] as const satisfies readonly (keyof HealthSettings)[];
// A disabled indicator raises neither warning nor alert (missing = enabled).
export const HEALTH_OVERRIDE_ENABLED_KEYS = ['cpuEnabled', 'memoryEnabled', 'loadEnabled', 'diskEnabled', 'smartTemperatureEnabled', 'smartWearEnabled'] as const;
export type HealthEnabledKey = (typeof HEALTH_OVERRIDE_ENABLED_KEYS)[number];
export type HealthEnabled = Partial<Record<HealthEnabledKey, boolean>>;
export type HealthOverrides = Partial<Pick<HealthSettings, (typeof HEALTH_OVERRIDE_NUMBER_KEYS)[number]>> & HealthEnabled;

export interface AptSummary {
  upgradable: number;
  security: number;
  held: number;
  rebootRequired: boolean;
  // pending upgrades that will require a reboot once installed
  rebootPending: number;
  // packages apt-get autoremove would remove; null when the agent does not report it
  autoremovable: number | null;
}

// Docker compose stacks reported by the agent (see agent/protocol.go).
export interface DockerContainer {
  id: string;
  name: string;
  state: string; // running, exited, restarting, paused, created, dead
  status: string;
  health?: string; // healthy, unhealthy, starting
  imageId: string;
  // journals of the containers collected on the host (homelab#346): created with the log settings, its lines are sent
  logFollowed?: boolean;
}

export interface DockerService {
  name: string;
  image: string;
  containers: DockerContainer[];
  // container outside the compose file (created by another container): logs only
  external?: boolean;
}

export type StackStatus = 'running' | 'partial' | 'stopped' | 'down';

export interface DockerStack {
  name: string;
  workingDir: string;
  configFiles: string[];
  envFiles: string[];
  status: StackStatus;
  services: DockerService[];
}

export interface DockerImage {
  ref: string;
  id: string; // image the tag points to locally
  digest: string; // registry digest it was pulled from ("" for local builds)
  // every registry digest of the local image (agents >= this field; older ones only send digest)
  digests?: string[];
}

export interface DockerReport {
  checkedAt: number;
  engine: string;
  compose: string;
  stacks: DockerStack[];
  images: DockerImage[];
  // collector of the journals of the containers, while it is set up on the host (agent/logcollect.go)
  logCollect?: LogCollectState;
}

// The collector of the journals of the containers as the agent finds it (capability docker_log_collect, homelab#346).
export interface LogCollectState {
  address: string;
  port: number;
  // ok: daemon.json writes json-file with the compose labels, and Docker was restarted since
  daemon: 'ok' | 'drift';
  daemonDetail?: string;
  collector: 'running' | 'stopped' | 'absent';
  // the log server refuses the connection where the collector sends
  unreachable?: string;
}

// Last registry check (docker_check): digest of each tag on its registry.
export interface DockerUpdates {
  checkedAt: number;
  // local: built on the host, nothing to compare with (agents >= this field)
  images: { ref: string; digest?: string; error?: string; local?: boolean }[];
}

// Network an agent reaches the hub (and the PBS) through, chosen when the host is created; absent: lan
export const ACCESS_NETWORKS = ['lan', 'tailscale'] as const;
export type AccessNetwork = (typeof ACCESS_NETWORKS)[number];

export interface HostDoc {
  _id: ObjectId;
  name: string;
  // free text of the first versions, moved to a tag at start (migrateGroups)
  group?: string;
  siteId?: string;
  tags?: string[];
  // absent: lan. Fixed at creation: changing it means reinstalling the agent
  accessNetwork?: Exclude<AccessNetwork, 'lan'>;
  // legacy bearer token (agents before TLS): such hosts must be reinstalled
  tokenHash?: string;
  // single-use enrollment code of the install command (sha256), valid until enrollExpiresAt
  enrollCodeHash?: string;
  enrollExpiresAt?: Date;
  // sha256 of the client certificate the agent authenticates with (mTLS)
  certFingerprint?: string;
  certIssuedAt?: Date;
  // end of validity of that certificate (read from it at each connection)
  certNotAfter?: Date;
  // renewed certificate sent to the agent: accepted too until the agent connects with it, then the only one (certRenew.ts)
  nextCertFingerprint?: string;
  nextCertIssuedAt?: Date;
  // last automatic renewal attempt (one a day at most)
  certRenewAttemptAt?: Date;
  // address the enrollment code was used from (certIssuedAt: when)
  enrollIp?: string;
  createdAt: Date;
  enrolledAt?: Date;
  lastSeenAt?: Date;
  lastAutoCheckAt?: Date;
  agentVersion?: string;
  // version floor of the updates of a release agent (anti-rollback; absent: development agent or older than the floor)
  agentMinVersion?: string;
  // actions announced by the agent (absent with old agents)
  capabilities?: string[];
  // sha256 of the agent binary, compared with the one the hub distributes
  agentHash?: string;
  lastAgentUpdateAt?: Date;
  // sha256 of the binary the last automatic update installed
  lastAgentUpdateHash?: string;
  // packages upgraded during the last 24 h (see installed.ts)
  recentlyInstalled?: InstalledPackage[];
  info?: HostInfo;
  // published report (updateWaves.ts, homelab#450): the raw one without the packages waiting for the next wave
  apt?: AptReport;
  aptSummary?: AptSummary;
  // the last report as the agent sent it, and the packages waiting for the next wave (absent: stored by an older hub)
  aptRaw?: AptReport;
  aptPending?: PendingPackage[];
  docker?: DockerReport;
  ups?: UpsReport;
  health?: HealthSnapshot;
  smartDevices?: string[];
  // health alerts accepted by the user (see healthSilence.ts)
  healthSilenced?: { key: string; level: 'warn' | 'alert' }[];
  // per-host overrides of the global health thresholds
  healthOverrides?: HealthOverrides;
  // Windows: user sessions (agent session_report)
  sessions?: SessionReport;
  dockerUpdates?: DockerUpdates;
  lastDockerAutoCheckAt?: Date;
  // the last registry check as the agent sent it, and the digests waiting for the next wave (dockerUpdates: the published one)
  dockerUpdatesRaw?: DockerUpdates;
  dockerPending?: PendingImage[];
  // end of the last manual check: what was seen until then is published, waves or not
  updatesReleasedAt?: Date;
  // local images changed since the last registry check: a docker_check is due as soon as the host is free
  dockerRecheck?: boolean;
  // compose stacks managed elsewhere (own update system...): listed, but no state nor action
  unmanagedStacks?: string[];
  // stacks whose container journals are left out on purpose (not « to recreate »): the choice of the admin
  logIgnoredStacks?: string[];
  // standardisation: what this host does differently from the standard configuration, last check
  setupOverrides?: SetupOverrides;
  setup?: SetupState;
  // keys outside the manifest the admin validated, bound to their fingerprint (dropped when the key leaves the host)
  ackedKeys?: AckedKey[];
  // new host: the standard configuration is applied at its first connection (Paramètres > Standardisation)
  setupPending?: boolean;
  // not connected permanently (laptop...): being offline is expected, neither an error nor an alert
  roaming?: boolean;
  // an offline host raises a critical alert instead of a warning
  critical?: boolean;
  // automatic security updates chosen in its options (autoUpgrade.ts)
  autoSecurityUpdates?: boolean;
  // journals of the containers sent too (homelab#346, #347): always to the log server of the host (its option « Envoi des
  // journaux »), turned on from Rôles › Logs
  dockerLogs?: { enabled: true };
  // Proxmox VE guest this host is (one of its MAC addresses), recomputed at each PVE poll; see pve.ts
  pve?: HostPveLink | null;
  // link to a guest set aside when it broke (guest gone from the inventory, cluster removed): offered again (candidate,
  // from the inventory) or forgotten by hand, never on its own
  pveLost?: HostPveLost | null;
  // snapshot of a PBS mounted read-only on this host (pbsMount.ts); one in all the hub
  pbsMount?: PbsMount;
  // backups run by the agent (see backupJobs.ts): its PBS token, and the last definition it applied
  // store: datastore the token was given rights on (token created by the command of the UI); unknown otherwise
  // services its agent found that may become roles of the hub (undefined: never reported)
  roleCandidates?: RoleCandidate[];
  // local policy of the host, as its agent reports it (policy.go); undefined: agent too old to tell
  policy?: HostPolicy;
  pbsCredential?: { tokenId: string; tokenSecret: string; updatedAt: Date; store?: string };
  backupSync?: { hash: string; at: Date; error?: string | null };
  // Windows: path of the directory CLI of Nimbus Backup, installed by hand (sent with the definition)
  backupClientPath?: string;
  // Nextcloud AIO plugin of this host (nextcloud.ts): what its generated backup jobs back up
  nextcloud?: NextcloudPlugin | null;
  // backup settings kept when the main PBS was disconnected (disconnect.ts), offered again once it is back
  backupCache?: BackupCache | null;
}

// Settings of the Nextcloud AIO plugin of a host: one datastore per part backed up (null: not backed up).
export interface NextcloudPlugin {
  workDir: string; // database/ and config/ below it
  keep: number; // dumps kept on the host
  schedule: string;
  enabled: boolean;
  database: string | null;
  config: string | null;
  users: { id: string; store: string }[];
  // data directory found by the agent at the last save (directories of the users)
  dataDir: string;
  updatedAt: Date;
}

// What a host had before the main PBS was disconnected: its jobs entered by hand (each one restored or
// dropped from the host page), the settings of the Nextcloud plugin (restored from its dialog) and the id
// of its token, created again with the same id (the groups it wrote stay its own).
export interface BackupCache {
  at: Date;
  tokenId?: string;
  jobs: CachedBackupJob[];
  nextcloud?: NextcloudPlugin | null;
}

export type CachedBackupJob = Omit<BackupJobDoc, 'hostId' | 'lastRun' | 'plugin'>;

export interface HostPveLink {
  cluster: string;
  vmid: number;
  type: 'lxc' | 'qemu';
  node: string;
  name: string;
  // part of an enabled backup job of the cluster
  covered: boolean;
}

export interface HostPveLost {
  link: HostPveLink;
  at: Date;
  // guest of the inventory the host matches now (the same one: restore the link; another one: link to it), else null
  candidate: HostPveLink | null;
}

// Standardisation of the hosts (see setup.ts and agent/setup.go): options in three sections, the
// system, root and an optional user. Ids are also the ones of the agent checks.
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
// Options that give access to the hosts (root keys, sudo user and its keys), pushed together by Appliquer les accès
export const ACCESS_OPTIONS = ['root_keys', 'user', 'user_keys'] as const satisfies readonly SetupOption[];
export const PROMPT_STYLES = ['none', 'classic', 'starship'] as const;
export const MOTD_STYLES = ['none', 'homelab', 'fastfetch'] as const;
export type PromptStyle = (typeof PROMPT_STYLES)[number];
export type MotdStyle = (typeof MOTD_STYLES)[number];

export interface SetupValues {
  packages: string[];
  ssh_password: boolean; // password logins allowed
  // log-server role the journals of the host are sent to (rsyslog); "": no forwarding (a host value: this host sends nothing)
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
// options whose host value can be the standard list plus additions
export const LIST_OPTIONS = ['packages', 'root_keys', 'user_keys'] as const;
export type ListOption = (typeof LIST_OPTIONS)[number];

// enabled: part of the standard configuration (applied, checked); value: also the default of a host
export type SetupOptions = { [K in SetupOption]: { enabled: boolean; value: SetupValues[K] } };

export interface SetupProfile {
  _id: 'setup';
  // applied to a new host at its first connection
  autoApply: boolean;
  options: SetupOptions;
  fastfetch: string; // JSON configuration of fastfetch (welcome screen 'fastfetch')
  starship: string; // TOML configuration of Starship (prompt 'starship')
}

// Host value of an option, absent: the standard one. off: neither applied nor checked; extra: the
// standard list plus these items.
export type SetupOverride<K extends SetupOption> = { mode: 'off' } | { mode: 'custom'; value: SetupValues[K] } | { mode: 'extra'; add: string[] };
export type SetupOverrides = { [K in SetupOption]?: SetupOverride<K> };

export interface SetupCheck {
  module: SetupOption;
  state: 'ok' | 'drift' | 'na' | 'error';
  detail?: string;
  // log_forward, set by the hub: the log server the host was told to send to, and whether its drift is a silence (the
  // file is conform but the server receives nothing, logs.ts)
  role?: string;
  silent?: boolean;
}

// authorized_keys inventory of a host, as reported by its agent
export interface AccessKey {
  account: string;
  type: string;
  fingerprint: string;
  comment?: string;
  options?: boolean;
  managed: boolean; // in the configuration or added by the agent earlier; false: unknown key
}
export interface AckedKey {
  account: string;
  fingerprint: string;
}
export interface AccessReport {
  status: 'ok' | 'error'; // error: agent of the signed manifest (homelab#312) that could not read it, keys not checked
  detail?: string;
  keys: AccessKey[];
}

export interface SetupState {
  checkedAt: number;
  user: string;
  modules: SetupCheck[];
  access?: AccessReport;
}

export const APT_ACTIONS = ['apt_report', 'apt_update', 'apt_upgrade', 'apt_full_upgrade', 'apt_autoremove'] as const;
// hosts without APT (Unraid...) do not announce apt_update
export const hasApt = (h: { capabilities?: string[] }) => !!h.capabilities?.includes('apt_update');
// docker_recreate: compose up --force-recreate (capability docker_recreate), for the containers to take the log settings
export const DOCKER_ACTIONS = ['docker_up', 'docker_stop', 'docker_restart', 'docker_update', 'docker_recreate'] as const;
export const JOB_ACTIONS = [
  'apt_report',
  'apt_update',
  'apt_upgrade',
  'apt_full_upgrade',
  'apt_autoremove',
  'reboot',
  'shutdown',
  'lock',
  'agent_update',
  'docker_check',
  ...DOCKER_ACTIONS,
  'setup_apply',
] as const;
// backup_run: launched from the backup job only (it names the job), never through the generic job routes
// offsite_run: copy to the secondary PBS, run by the hub (offsite.ts); backupJobName names the backup
// db_restore: restore of a mounted dump into a new database (dbRestore.ts), launched from its dialog only
// agent_install: agent installed in a CT by the agent of its node, from the PVE inventory (pveInstallRun.ts), never through the generic job routes
// apt_auto_set: automatic security updates turned on or off, from the options of the host (autoUpgrade.ts)
// docker_log_collect: collector of the journals of the containers set up or removed, from the Docker block (dockerLogs.ts)
export type JobAction = (typeof JOB_ACTIONS)[number] | 'backup_run' | 'backup_install' | 'offsite_run' | 'agent_install' | 'db_restore' | 'apt_auto_set' | 'docker_log_collect';
export type JobStatus = 'running' | 'success' | 'failed';

// What a db_restore job is about, shown in Activité.
export interface DbRestoreInfo {
  kind: 'mongodb' | 'postgres';
  source: string; // database in the dump
  target: string; // new database
  container?: string;
}

export interface JobDoc {
  _id: ObjectId;
  hostId: ObjectId;
  hostName: string;
  action: JobAction;
  packages: string[];
  // docker actions: target stack, and service when the action is limited to one
  stack?: string;
  service?: string;
  // lock: the Windows session locked
  sessionId?: number;
  // setup_apply: options applied
  modules?: SetupOption[];
  // backup_run: the backup job (BackupJobDoc) and its name
  backupJobId?: ObjectId;
  backupJobName?: string;
  // backup_install: apt | docker
  method?: 'apt' | 'docker';
  // apt_auto_set: turned on or off
  autoEnabled?: boolean;
  // docker_log_collect: the log server and where the collector sends (role null: collector removed), the stacks recreated
  logCollect?: { role: string | null; address?: string; port?: number; recreate?: string[] };
  // db_restore: what is restored where (never the credentials)
  dbRestore?: DbRestoreInfo;
  // agent_install: the CT and the host it becomes (the enrollment code is never stored)
  installTarget?: { cluster: string; vmid: number; node?: string; hostId: ObjectId };
  trigger: 'manual' | 'schedule' | 'retry' | 'homeassistant' | 'enroll';
  // upgrades: what waits for the next wave and the job installs too (APT package names, Docker image references)
  alsoPending?: string[];
  // who launched it (manual and Home Assistant jobs; none for the planned ones)
  by?: JobBy;
  status: JobStatus;
  createdAt: Date;
  finishedAt?: Date;
  exitCode?: number;
  error?: string;
  log: string;
}

// Who did something, copied into the entry: it stays readable once the account or the key is gone.
//   user           a session of the UI
//   apiKey         an API key of an account (name: the account, keyName: the key)
//   homeassistant  a command received over MQTT (the broker does not say who published it; keyName: its topic)
//   cli            hm-admin, inside the hub container
//   agent          an agent (enrollment)
//   anonymous      nobody logged in (failed login: name is the account tried, when it exists)
export interface AuditActor {
  kind: 'user' | 'apiKey' | 'homeassistant' | 'cli' | 'agent' | 'anonymous';
  id?: ObjectId;
  name: string | null;
  profile?: string;
  keyId?: ObjectId;
  keyName?: string;
}

export type JobBy = Pick<AuditActor, 'kind' | 'name' | 'keyName'>;

export const AUDIT_CATEGORIES = ['auth', 'account', 'apiKey', 'host', 'job', 'settings', 'setup'] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

// History of the journals of a host hidden before `since` (homelab#355): a mask on the queries, nothing is deleted.
export interface LogCutoffDoc {
  // the hostname as the journals carry it
  _id: string;
  since: Date;
  by: string | null;
  at: Date;
}

// A benign message left out of the journals (homelab#379): a condition on the queries, nothing is deleted. pattern: words
// looked for whatever the case, or a regular expression (RE2, the syntax of VictoriaLogs) when regex; hostnames and apps
// narrow it (raw names as the journals carry them; none: every host, every application).
export interface LogIgnoreRuleDoc {
  _id: ObjectId;
  pattern: string;
  regex: boolean;
  hostnames: string[];
  apps: string[];
  // why the message is benign
  comment: string;
  enabled: boolean;
  by: string | null;
  at: Date;
  updatedBy?: string | null;
  updatedAt?: Date;
}

// One key action on the hub (audit.ts): only added, never changed nor removed; Mongo drops it after a year.
export interface AuditDoc {
  _id: ObjectId;
  at: Date;
  category: AuditCategory;
  // stable name of the action: 'auth.login', 'account.create', 'settings.pbs'…
  action: string;
  actor: AuditActor;
  // client address (behind a trusted proxy: the one it reports)
  ip?: string;
  target?: { kind: string; id?: string; name?: string };
  // what was done, never a secret (audit.ts: safeDetails)
  details?: Record<string, unknown>;
  ok: boolean;
  error?: string;
  // grouped entries (failed logins of an address in a minute)
  count?: number;
}

export const PROFILES = ['admin', 'operator', 'viewer'] as const;
export type Profile = (typeof PROFILES)[number];
// built-in recovery account, see hub/src/cli.ts
export const SUPERADMIN = 'superadmin';

export interface UserDoc {
  _id: ObjectId;
  username: string;
  // optional full name shown in the UI; the username stays the login
  displayName?: string;
  profile: Profile | typeof SUPERADMIN;
  passwordHash: string | null;
  // temporary password (new account or reset): everything but changing it is refused
  mustChangePassword?: boolean;
  // superadmin only: the one-time password is refused after this date
  passwordExpiresAt?: Date;
  createdAt: Date;
  lastLoginAt?: Date;
}

// API key of an account (`Authorization: Bearer hm_…`): only its hash is stored. The key has the rights
// of the account's profile.
export interface ApiKeyDoc {
  _id: ObjectId;
  userId: ObjectId;
  name: string;
  hash: string; // sha256 of the key
  createdAt: Date;
  lastUsedAt?: Date;
}

export interface SessionDoc {
  _id: string; // sha256 of the cookie token
  userId: ObjectId;
  // effective end, the earliest of endsAt and the idle timeout from lastSeenAt (TTL index)
  expiresAt: Date;
  // the fields below are missing on the sessions opened before homelab#291
  // absolute end, fixed at the login
  endsAt?: Date;
  createdAt?: Date;
  lastSeenAt?: Date;
  // last client address and browser it was used from
  ip?: string;
  userAgent?: string;
  // when the session was proven with a passkey: login with one, or one registered in it
  mfaAt?: Date;
}

// Passkey (WebAuthn credential) of an account, second factor of its logins (homelab#291).
export interface PasskeyDoc {
  _id: ObjectId;
  userId: ObjectId;
  credentialId: string; // base64url
  publicKey: string; // COSE, base64url
  counter: number;
  transports?: string[];
  name: string;
  // synced by its provider (password manager, cloud account) rather than bound to one device
  backedUp: boolean;
  createdAt: Date;
  lastUsedAt?: Date;
}

// Internal PKI of the hub (see pki.ts): its CA signs the TLS certificate of the agent port and
// the client certificates of the agents.
export interface PkiDoc {
  _id: 'pki';
  caCert: string; // PEM
  caKey: string; // PKCS#8 PEM
  serverCert: string;
  serverKey: string;
  createdAt: Date;
}

// Certificate of the TLS port of the UI, issued by the CA of the hub (uiTls.ts); the key sealed with the master key
export interface UiTlsDoc {
  _id: 'uiTls';
  cert: string; // PEM
  key: string; // PKCS#8 PEM
  sans: string[];
  notAfter: Date;
  createdAt: Date;
}

export interface AgentSettings {
  _id: 'agents';
  autoUpdate: boolean;
  // URL of the hub UI (links, and host of the agent address); empty: the address used in the browser
  hubUrl: string;
  // port the agents reach the TLS agent server on (published port of AGENT_TLS_PORT)
  agentPort: number;
  // host name or IP of the hub on the tailnet, typed by hand; empty: the Tailscale access network is not offered
  tailscaleHub: string;
  // how often the hub asks each agent to run `apt-get update` (0 = never); not used in waves
  checkIntervalHours: number;
  // publication of the updates: as they come, or in waves (updateWaves.ts, homelab#450)
  publication: UpdatePublication;
}

export type HaLevel = 'minimal' | 'standard' | 'full';
export type HaSection =
  | 'counters' | 'tops' | 'equipments' | 'apt' | 'docker' | 'ups' | 'backup' | 'probes' | 'sessions' | 'actions' | 'diagnostics';
// custom: the sections are picked one by one
export interface HaDetail {
  level: HaLevel | 'custom';
  sections: HaSection[];
}

// the only actions Home Assistant may run through MQTT (see MQTT_ACTIONS)
export type MqttAction = 'apt_update' | 'apt_upgrade' | 'docker_check' | 'docker_update' | 'agent_update';

// The domains a role publishes line by line, and what it publishes of each: none, one entity on the root and the sites
// (summary), or a device per host with its sub-components (hosts).
export type HaLine = 'apt' | 'docker' | 'backup';
export type HaLineMode = 'none' | 'summary' | 'hosts';

// A role of the hub published to a Home Assistant (omada-controller or esphome): its alerts only, or every device it
// sees (sensors: CPU and memory of the Omada ones).
// info: a role that sees no device (PBS, PVE, MQTT broker, logs, homelab#449), nothing to choose
export type HaRoleMode = 'alerts' | 'devices' | 'info';
export interface HaRolePublication {
  id: string; // role id
  mode: HaRoleMode;
  sensors: boolean;
}

// What a home-assistant role publishes (homeassistant/publication.ts, homelab#448). The alerts are always published.
export interface HaPublication {
  tops: boolean; // top 5 CPU / memory / disk on the root
  lines: Record<HaLine, HaLineMode>;
  // the updates of a line, published with its devices only (mode hosts)
  actions: { apt: boolean; docker: boolean };
  // ups, sessions: bring their hosts; diagnostics, agentUpdate: on the published hosts
  options: { ups: boolean; sessions: boolean; diagnostics: boolean; agentUpdate: boolean };
  roles: HaRolePublication[]; // none by default
}

// The Home Assistant bridge as it was before the roles (settings._id 'homeassistant', one for the whole homelab): read
// once by migrateHaSettings, which makes it a home-assistant role (homelab#361).
export interface LegacyHomeAssistantSettings {
  _id: 'homeassistant';
  enabled: boolean;
  brokerRoleId?: string;
  // broker typed before the roles, kept while no role is chosen (migrateHaBroker links it when a role matches)
  broker: string;
  username: string;
  password: string;
  topic: string;
  discoveryPrefix: string;
  publicUrl: string;
  detail?: HaDetail;
  groupBySite?: boolean;
}

// What one bridge publishes with (homeassistant/bridge.ts): the config of its role, with the address, account and TLS
// material of its broker role ('' when the broker role is gone or its host has no address yet).
export interface HaBridgeSettings extends HomeAssistantConfig {
  roleId: string;
  broker: string; // mqtt://host:1883, mqtts://...
  username: string;
  password: string;
  tls?: MqttTls;
  // name of the site of a role of a site, for the root device
  siteName?: string;
}

// --- Backups (Proxmox Backup Server, see pbs.ts) ------------------------------------------

export interface PbsDatastoreUsage {
  store: string;
  total: number; // bytes
  used: number;
  avail: number;
}

// Agent that administers a PBS (pbsAgent.ts): the host it runs on, natively or in a container,
// found by pbs_detect and validated by the admin.
export interface PbsAgentLink {
  hostId: string;
  mode: 'native' | 'container';
  container?: string;
}

// The main PBS before its agent or its certificate changed: what the hub compares with, and revokes on when it is
// another server.
export interface PbsServerChange {
  at: Date;
  from: { agent?: PbsAgentLink; url: string; fingerprint: string; tokenId: string };
}

export interface PbsSettings {
  _id: 'pbs';
  // agent that creates the tokens on this PBS (all of them: monitoring, hosts)
  agent?: PbsAgentLink;
  url: string; // https://pbs:8007
  // sha256 of the PBS certificate (AB:CD:...), pinned; empty: verified against the system CAs
  fingerprint: string;
  tokenId: string; // user@realm!token
  tokenSecret: string;
  // address of the PBS for the hosts of the Tailscale access network (same certificate); empty: they cannot back up
  tailscaleUrl?: string;
  // last poll
  polledAt?: Date;
  pollError?: string | null;
  statsError?: string | null; // collection of the backup statistics (pbsStats.ts)
  datastores?: PbsDatastoreUsage[];
  // datastores listed by the last poll that succeeded (the usage above may miss one); the changes of the PBS
  // compare with them (pbsChanges.ts)
  stores?: string[];
  // datastores the rights of the tokens of the hosts were last set on (pbsChanges.ts extendHostTokens)
  aclStores?: string[];
  // agent or certificate changed: same server or another one, the admin says (pbsChanges.ts)
  serverChange?: PbsServerChange | null;
  // retention applied by the PBS (prune jobs, options of the datastores), see pbs.ts
  prune?: { store: string; ns: string; schedule: string | null; keep: Record<string, number> }[];
  // backups run by the agents: client image where proxmox-backup-client is not installed (the default
  // time zone of their jobs is the TZ of the hub, see backupJobs.ts)
  clientImage?: string;
  mountRoot: string; // root directory for read-only PBS snapshot mounts on destination hosts
  // second pass of the backups that failed (hosts and secondary): delay after the scheduled time, in
  // hours; 0: none; absent: DEFAULT_RETRY_HOURS
  retryAfterHours?: number;
}

// One backup group of the PBS: datastore + namespace + type + id.
// sources whose groups are not on the PBS: the PBS poll, its disconnection, its mount and the copies leave them alone
export const OFF_PBS_SOURCES = ['haos', 'pve-storage'] as const;
export type BackupSource = 'vzdump' | 'managed' | (typeof OFF_PBS_SOURCES)[number];

export interface BackupDoc {
  _id: string; // <store>/<ns>/<type>/<id>
  store: string;
  ns: string; // "" : root namespace
  type: string; // host | vm | ct
  backupId: string;
  comment?: string; // notes of the group (guest name for vm / ct)
  owner?: string;
  count: number;
  lastBackup: number; // unix ms of the last snapshot
  size: number | null; // bytes of the last snapshot
  verify: 'ok' | 'failed' | null; // verification of the last snapshot
  // host it belongs to, chosen by hand from the host page; null: orphan, not followed
  hostId: ObjectId | null;
  staleHours?: number | null; // own threshold (hours), else the rhythm of the group
  times?: BackupSnapshot[]; // last snapshots, oldest first
  retention?: number | null; // finest period kept by the prune policy (ms)
  seenAt: Date; // last poll that saw it
  gone?: boolean; // no longer on the PBS
  keptGone?: boolean; // gone with a removed datastore, kept by the admin: not asked again (pbsChanges.ts)
  // backups of a deleted host, kept: shown as an archive while the group is attached to no host
  archived?: { host: string; at: number };
  // vzdump: attached by the PVE poll to the host of the guest; managed: written by a backup job of the
  // hub (backupJobs.ts); haos: destination of the Home Assistant backups of a HAOS host, reported by its
  // agent (haBackups.ts, not on the PBS); pve-storage: vzdump archives of the guest of a host on a storage of
  // the cluster that is not the followed PBS (pve.ts, not on the PBS). None is attached by hand.
  source?: BackupSource;
  pve?: BackupPve;
  managed?: BackupManaged;
  ha?: BackupHa;
  // expected by a PVE job but never seen on the PBS yet
  placeholder?: boolean;
  // pve-storage: archives hidden from the token (listing them needs VM.Backup, not in PVEAuditor): count unknown,
  // last backup from the last successful task
  unlisted?: boolean;
  // copy to the secondary PBS (offsite.ts); written by the routes and the poll of the secondary only
  offsite?: BackupOffsite;
}

// Copy of a group to the secondary PBS: the sync job of its datastore and namespace, pulled by the
// secondary. Enabled by the admin; the rest is the poll of the secondary and the runs followed.
export interface BackupOffsite {
  enabled: boolean;
  jobId: string; // sync job of its datastore and namespace (offsite.ts syncJobId)
  since: number; // enabled at (ms)
  // the sync job could not be created / updated (reconciliation)
  error?: string | null;
  // poll of the secondary: the copied group
  lastBackup?: number | null; // unix ms of the last snapshot copied
  count?: number;
  verify?: 'ok' | 'failed' | null;
  size?: number | null; // of the last snapshot copied
  times?: BackupSnapshot[]; // last snapshots on the secondary, oldest first (timeline)
  // last run of its sync job, for this group (a group can fail in a run that copies others)
  lastRun?: { start: number; end: number; ok: boolean; error?: string } | null;
  // run of its sync job being followed by the hub: its task and the job of the hub (Activité); current: this
  // group is the one being copied
  running?: { upid: string; start: number; jobId: string; current?: boolean } | null;
  // last task recorded as a job (a run the hub did not follow is recorded at the next poll)
  recordedUpid?: string | null;
}

// Secondary PBS (settings._id 'pbs-remote'): pulls from the main PBS the groups chosen one by one.
// Read-only mount of a snapshot (pbsMount.ts), kept on the host it is mounted on. Written before the
// volatile token is created: whatever happens next, the hub knows a token may exist and revokes it.
// mounting: being set up; mounted; unmounting: asked (or the mount was lost), waiting for the agent of the
// host to unmount and / or for the agent of the PBS to revoke the token.
export type PbsMountSource = 'main' | 'offsite';
export interface PbsMount {
  state: 'mounting' | 'mounted' | 'unmounting';
  source: PbsMountSource;
  link: PbsAgentLink; // agent of the PBS: creates and revokes the token
  groupId: string; // BackupDoc of the main PBS
  label: string;
  store: string; // datastore on the PBS of the source
  ns: string;
  type: 'host' | 'ct';
  backupId: string;
  time: number; // unix s of the snapshot
  archive: string; // root.pxar.didx
  mountRoot: string;
  tokenId: string; // the secret is never stored
  restoreJobId?: ObjectId; // db_restore job reading this mount: unmounted once it is over (pbsMount.ts)
  path?: string;
  slow?: boolean; // reads across sites
  startedAt: Date;
  mountedAt?: Date;
  unmounted?: boolean; // unmounting: done on the host
  revoked?: boolean; // unmounting: token revoked
  error?: string | null; // last failure of the unmount or of the revocation
}

export interface PbsRemoteSettings {
  _id: 'pbs-remote';
  agent?: PbsAgentLink;
  url: string;
  tailscaleUrl?: string;
  fingerprint: string;
  store: string; // target datastore, the one the token of the hub has rights on
  tokenId: string; // token of the hub on the secondary
  tokenSecret: string;
  readerTokenId: string; // token on the main PBS, used by the secondary to pull
  readerTokenSecret: string;
  // remote entry last written on the secondary (hash of address, fingerprint, reader token)
  remoteHash?: string;
  // daily series of the copies, started by the agent of the secondary (agent offsite.go): HH:MM
  startTime?: string;
  agentAck?: string | null; // hash of the definition the agent applied
  agentError?: string | null; // the agent refused the definition
  agentReport?: (OffsiteSeriesReport & { receivedAt: Date }) | null;
  polledAt?: Date;
  pollError?: string | null;
  usage?: PbsDatastoreUsage | null;
}

// State of the series, as the agent of the secondary reports it (offsite_report).
export interface OffsiteSeriesReport {
  hash: string;
  day: string; // last series started (YYYY-MM-DD), "": never
  total: number; // jobs of that series
  pending: string[]; // not started yet
  running?: { jobId?: string; upid: string; start: number } | null; // sync task running (jobId: one of ours)
  nextStart: number; // unix ms, 0: nothing to copy
  error?: string;
  retry?: boolean; // the series in progress is the second pass of the day
}

// One snapshot of the history of a group: its date and its verification; size and note when known
// (absent from the history stored before them, filled again by the next poll or report).
export interface BackupSnapshot {
  t: number; // unix ms
  verify: 'ok' | 'failed' | null;
  size?: number | null; // bytes
  note?: string | null; // PBS: comment of the snapshot (vzdump: guest name); Home Assistant: name of the backup
  automatic?: boolean; // Home Assistant: made by the automatic backups
}

// --- Proxmox VE clusters (see pve.ts) -------------------------------------------------------

// A cluster as pve.ts reads it: a pve-cluster role (roles.ts), its node as agent.
export interface PveCluster {
  id: string; // short name, e.g. vouille
  name: string;
  url: string; // https://pve1:8006
  fingerprint: string;
  tokenId: string; // user@realm!token
  tokenSecret: string;
  agent?: { hostId: string }; // node whose agent created the token (pveAgent.ts)
  // filled by the poll
  timezone?: string; // of the nodes: the schedules are wall-clock times of it
  polledAt?: Date;
  pollError?: string | null;
  guests?: number;
  nodes?: PveNode[];
  // space of its storages (/cluster/resources?type=storage): a shared one (Ceph RBD, NFS...) once, a local one per node
  storages?: PveStorageUsage[];
}

export interface PveStorageUsage {
  storage: string;
  node: string | null; // null: shared by the nodes
  type: string; // rbd, lvmthin, zfspool, dir, nfs, pbs...
  used: number; // bytes
  total: number;
  path?: string; // dir: its directory, under a volume of the node
  vgname?: string; // lvm, lvmthin: its volume group, on disks of the node
}

// A disk of a guest, from its config: qemu scsi0 / virtio0 / sata0 / ide0, lxc rootfs / mp0 (bind mounts and CD-ROMs left out)
export interface PveGuestDisk {
  key: string; // scsi0, rootfs, mp0...
  storage: string; // ceph-vm, local-lvm...
  volume: string; // vm-100-disk-0, subvol-200-disk-0...
  sizeBytes?: number;
  mountpoint?: string; // lxc: where the CT mounts it (/ for rootfs, mp= of a mount point)
}

export interface PveNode {
  node: string;
  online: boolean;
}

// Clusters as stored before they were roles of the hub (migrated by migratePveClusters).
export interface PveSettings {
  _id: 'pve';
  clusters: PveCluster[];
}

// Sites, described in the settings (display order of the dashboard); a host belongs to one of them
// (siteId). main: main site, vpn: reached through a VPN, external: supervised from afar.
export const SITE_KINDS = ['main', 'vpn', 'external'] as const;
export type SiteKind = (typeof SITE_KINDS)[number];
// Display of the site card on the dashboard: large (timeline of the hosts, full width), medium (smaller, side by side),
// small (one indicator per domain, summed over the hosts).
export const SITE_FORMATS = ['large', 'medium', 'small'] as const;
export type SiteFormat = (typeof SITE_FORMATS)[number];
export const defaultSiteFormat: Record<SiteKind, SiteFormat> = { main: 'large', vpn: 'medium', external: 'small' };
export interface SiteConfig {
  id: string;
  name: string;
  kind: SiteKind;
  format: SiteFormat;
  color: TagColor;
}
export interface SitesSettings {
  _id: 'sites';
  sites: SiteConfig[];
}

// Tags put on the hosts (several per host), with their colour chosen at creation.
export const TAG_COLORS = ['zinc', 'red', 'orange', 'amber', 'lime', 'emerald', 'teal', 'sky', 'blue', 'violet', 'pink'] as const;
export type TagColor = (typeof TAG_COLORS)[number];
export interface TagConfig {
  id: string;
  name: string;
  color: TagColor;
}
export interface TagsSettings {
  _id: 'tags';
  tags: TagConfig[];
}

// Backup job of a cluster, as seen by one guest.
export interface PveJobRef {
  id: string;
  schedule: string;
  enabled: boolean;
  nextRun: number | null; // unix ms
  storage: string;
  // datastore and namespace of the storage on the followed PBS; null: another target
  store: string | null;
  ns: string | null;
}

export interface PveTaskResult {
  upid: string;
  at: number; // end, unix ms
  ok: boolean;
  error?: string;
  storage?: string; // target of the task, from its log
}

// A guest of the inventory of a cluster, replaced at each poll (pve.ts): never a host nor an equipment.
export interface GuestDoc {
  _id: string; // <cluster>/<vmid>
  cluster: string;
  vmid: number;
  type: 'lxc' | 'qemu';
  node: string;
  name: string;
  status: string; // running, stopped, paused; unknown when its node is offline
  macs: string[];
  // lxc: ostype and arch of its config (debian, alpine, unmanaged…; amd64, arm64…)
  ostype?: string;
  arch?: string;
  jobs: PveJobRef[];
  lastTask?: PveTaskResult | null;
  // last successful backup task (a backup of a storage that cannot be listed dates from it)
  lastOk?: PveTaskResult | null;
  // the same, by storage of its jobs
  results?: { storage: string; lastTask: PveTaskResult | null; lastOk: PveTaskResult | null }[];
  // vzdump archives on the storages of its jobs other than the followed PBS, by storage; absent: not listed
  archives?: { storage: string; times: BackupSnapshot[] }[];
  tz: string;
  seenAt: Date;
  // written by refreshLinks: the host it is (one of its MAC addresses), or a MAC shared with another guest
  hostId?: string | null;
  ambiguous?: boolean;
  // its disks (config) and, for a container, the space its root file system uses (PVE does not know it for a VM)
  disks?: PveGuestDisk[];
  diskUsed?: number;
}

// Backup of directories defined in the hub and run by the agent of the host (see backupJobs.ts).
export interface BackupArchive {
  name: string; // <name>.pxar
  path: string;
}

export interface BackupRun {
  start: number; // unix ms
  end: number;
  ok: boolean;
  error?: string | null;
  trigger: string; // schedule | catchup | connect | retry | manual
  jobId?: ObjectId | null; // JobDoc of the run
  dumps?: DumpInfo[]; // database job: the dumps of the run
}

// Size of a dump of a run and of its database, reported by the agent (-1: unknown).
export interface DumpInfo {
  archive: string;
  database?: string; // empty: PostgreSQL globals, or the whole cluster
  dbSize: number;
  dumpSize: number;
}

// Kind of backup job: directories, or the dump of databases (agent/database.go), whose dumps (one
// sub-directory of workDir each) are the archives of the snapshot (dumpArchives in backupJobs.ts).
export type BackupJobKind = 'directories' | 'postgres' | 'mongodb' | 'nextcloud';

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

export interface BackupJobDoc {
  _id: ObjectId;
  hostId: ObjectId;
  name: string;
  archives: BackupArchive[];
  excludes: string[];
  store: string;
  ns: string;
  backupId: string; // fixed at creation: the group on the PBS
  schedule: string; // calendar event (calendar.ts); empty when connectEveryDays is set
  // roaming hosts: instead of a schedule, run when the agent connects, at most once every N days
  // (since the last successful run)
  connectEveryDays?: number;
  timezone: string;
  enabled: boolean;
  kind?: BackupJobKind; // absent: directories
  database?: DatabaseDump | null;
  // first form of the database jobs (agent 0.2.0 in development): read as kind + database
  prepare?: (DatabaseDump & { type: 'postgres' | 'mongodb'; cleanup?: boolean }) | null;
  // generated by a plugin (nextcloud.ts): changed or removed through it only
  plugin?: JobPlugin | null;
  createdAt: Date;
  updatedAt: Date;
  lastRun?: BackupRun | null;
}

// part of a Nextcloud AIO instance a generated job backs up: database, config or user:<id>
export interface JobPlugin {
  name: 'nextcloud';
  part: string;
}

export interface BackupManaged {
  jobId: string;
  name: string;
  tz: string;
  schedule: string;
  connectEveryDays?: number;
  enabled: boolean;
  lastRun?: { at: number; ok: boolean; error?: string | null; dumps?: DumpInfo[] } | null;
  kind?: BackupJobKind;
  database?: DatabaseDump | null;
  plugin?: JobPlugin | null;
  // the agent applied the current definition
  synced: boolean;
  // creation of the job (unix ms): runs scheduled before it are not expected
  since?: number;
}

// Destination (backup agent of Core) of the Home Assistant backups, see haBackups.ts.
export interface BackupHa {
  agentId: string; // backup.local, hassio.local, sftp_storage...
  // the automatic backups go to this destination
  automatic: boolean;
  schedule: { recurrence: string; days: string[]; time: string | null } | null;
  tz: string; // of Home Assistant
  // unix ms of the automatic backups (all destinations)
  next: number | null;
  lastAttempted: number | null;
  lastCompleted: number | null;
  // last automatic backup that failed to reach this destination
  failedAt: number | null;
  // destination that could not be listed
  error: string | null;
}

export interface BackupPve {
  cluster: string;
  vmid: number;
  tz: string;
  jobs: PveJobRef[]; // jobs writing this group
  lastTask?: PveTaskResult | null;
}

// Alerts of a host over the last days (alerts.ts): latest observed level of the day in each domain, with its reasons
export type AlertLevel = 'ok' | 'warn' | 'alert';
export type AlertDomain = 'system' | 'apt' | 'docker' | 'backup' | 'offsite' | 'ups' | 'mount' | 'health' | 'services';
export interface DayAlert {
  level: AlertLevel;
  reasons: string[];
}
export interface AlertDayFields {
  day: string; // YYYY-MM-DD, time zone of the hub
  // one field per domain (see monitoring.ts DOMAINS)
  system?: DayAlert;
  apt?: DayAlert;
  docker?: DayAlert;
  backup?: DayAlert;
  offsite?: DayAlert;
  ups?: DayAlert;
  mount?: DayAlert;
  health?: DayAlert;
  services?: DayAlert;
  updatedAt: Date;
  expiresAt: Date;
}
export interface HostAlertDoc extends AlertDayFields {
  _id?: ObjectId;
  hostId: ObjectId;
}
// The same for an equipment (only the connection and services domains apply)
export interface EquipmentAlertDoc extends AlertDayFields {
  _id?: ObjectId;
  equipmentId: ObjectId;
}

// Fill level of a datastore, last value of each day (pbsStats.ts recordUsage): the history of the usage
export interface StorageUsageDoc {
  _id: string; // <source>|<store>|<day>
  source: 'main' | 'offsite';
  store: string;
  day: number; // unix ms, local midnight
  used: number; // bytes
  total: number;
  at: Date; // for the TTL index
}

// One backup task of the main PBS (pbsStats.ts): what it really uploaded (new chunks, the PBS log's
// "Upload size") and how long it ran. Kept after the PBS drops the old task logs.
export interface BackupStatDoc {
  _id: string; // UPID of the task
  groupId: string; // <store>/<ns>/<type>/<id>, as BackupDoc._id
  start: number; // unix ms
  end: number;
  uploaded: number; // bytes
  ok: boolean;
  at: Date; // start, for the TTL index
}

// --- Probes (service checks seen from outside, see probes.ts) --------------------------------

// What a probe is attached to: a host (with an optional Docker stack of it) or an equipment. The site kind is in
// the model so that site probes need no rework, none is implemented.
export type ProbeSubject = { kind: 'host'; id: ObjectId; stack?: string } | { kind: 'equipment' | 'site'; id: ObjectId; stack?: never };

export const PROBE_TYPES = ['mqtt', 'ping', 'tcp', 'http', 'vpn'] as const;
export type ProbeType = (typeof PROBE_TYPES)[number];

// What one type of probe checks. mqtt: the last payload of the topic contains `contains`; without it, a
// message must have arrived within the timeout.
export type ProbeTarget =
  | { type: 'mqtt'; brokerId: string; topic: string; contains?: string }
  | { type: 'ping'; host: string }
  | { type: 'tcp'; host: string; port: number }
  | { type: 'http'; url: string; status?: number; keyword?: string; insecure?: boolean }
  // a site-to-site VPN of an Omada controller (vpnProbes.ts), made by the hub: the source is runFrom ('hub': still to
  // choose), host the target ('': still to choose)
  | { type: 'vpn'; roleId: string; vpnId: string; host: string };

// unknown: the measure is impossible (broker unreachable, runner offline), never a failed service
export type ProbeState = 'up' | 'down' | 'unknown';

export interface ProbeDoc {
  _id: ObjectId;
  subject: ProbeSubject;
  name: string;
  target: ProbeTarget;
  // where the probe runs: the hub, or the agent of another host (ping only, never the host it checks)
  runFrom: 'hub' | { hostId: ObjectId };
  intervalSec: number;
  timeoutSec: number;
  // failed measures in a row before the probe is down
  retries: number;
  // current state only, no series: the transitions are kept by the alert history
  state?: ProbeState;
  since?: Date; // last change of state
  message?: string | null; // why, when not up
  createdAt: Date;
}

// Measures of a probe over one day, by state (small history of the Probes page): kept a little longer than shown.
export interface ProbeDayDoc {
  _id: ObjectId;
  probeId: ObjectId;
  day: string; // YYYY-MM-DD, time zone of the hub
  up: number;
  down: number;
  unknown: number;
  expiresAt: Date;
}

// One measure of a probe (last hour of the Probes page): kept a little longer than shown.
export interface ProbeMeasureDoc {
  _id: ObjectId;
  probeId: ObjectId;
  at: Date;
  state: ProbeState;
  expiresAt: Date;
}

// A service found listening on a host, reported by its agent in the hello (agent/roles.go): the administrator
// activates it as a role of the hub carried by this host.
export interface RoleCandidate {
  type: 'mqtt-broker' | 'omada-controller' | 'log-server';
  process: string;
  port: number;
  // log-server: http (its query API) or syslog (a port it receives on)
  scheme: string;
  // loopback only: not reachable from the hub
  local?: boolean;
  // Mosquitto, read by the agent on the running process: its version, and whether dynamic-security is loaded
  version?: string;
  dynsec?: boolean;
}

export const BROKER_SCHEMES = ['mqtt', 'mqtts', 'ws', 'wss'] as const;
export type BrokerScheme = (typeof BROKER_SCHEMES)[number];

// --- Roles of the hub (see roles.ts) ------------------------------------------------------------

export const ROLE_TYPES = ['mqtt-broker', 'pve-cluster', 'pbs-primary', 'pbs-offsite', 'omada-controller', 'log-server', 'esphome', 'home-assistant'] as const;
export type RoleType = (typeof ROLE_TYPES)[number];
export const CARRIER_KINDS = ['host', 'equipment'] as const;
export type CarrierKind = (typeof CARRIER_KINDS)[number];

// What carries a role: the host it runs on (pve-cluster: the node whose agent created the token), or the equipment
// it is (an Omada controller that is a box of its own).
export interface RoleCarrier {
  kind: CarrierKind;
  id: ObjectId;
}

// A role the hub carries itself (esphome, home-assistant: what it does through the brokers of other roles), on no host nor
// equipment.
export interface HubCarrier {
  kind: 'hub';
}
export type AnyCarrierKind = CarrierKind | HubCarrier['kind'];

// mqtt-broker: an MQTT broker the probes listen to (distinct from the one of the Home Assistant bridge), reached at
// address (the first private IP of its host when absent) and port.
// TLS material of a broker (mqtts, wss), PEM. caPem: the authority the broker certificate must come from (else the
// system ones); clientCertPem + clientKeyPem: the certificate the hub presents (mutual TLS, the broker takes its name as
// the account). The key is sealed with the master key (storedSecrets.ts). Named *Pem: the audit never logs them.
export interface MqttTls {
  caPem?: string;
  clientCertPem?: string;
  clientKeyPem?: string;
}

// Set while the agent runs dynamic-security on the broker (mqttDynsec.ts): enabledAt; clientNotAfter, end of validity of
// the certificate of the hub. caPem, clientCertPem, clientKeyPem: the identity the hub administers the broker with (TLS
// listener, mutual TLS, account `hlm`), apart from the connection of the role (config.scheme/port/username), which the
// probes and the Home Assistant bridge keep using as before. The key is sealed (storedSecrets.ts).
export interface MqttDynsec extends MqttTls {
  enabledAt: Date;
  clientNotAfter: Date;
}

export interface MqttBrokerConfig extends MqttTls {
  dynsec?: MqttDynsec;
  scheme: BrokerScheme;
  port: number;
  address?: string;
  username: string;
  password: string;
}

// What the hub can do through something of the homelab, declared by the administrator. _id: unique among all the
// roles (probes name a broker by it).
export interface MqttBrokerRole {
  _id: string;
  type: 'mqtt-broker';
  name: string;
  carrier: RoleCarrier;
  config: MqttBrokerConfig;
  createdAt: Date;
}

// pve-cluster: the inventory of a Proxmox VE cluster (nodes, guests, their jobs and backup tasks) read through its API
// (pve.ts). cluster: its id, named by the guests (<cluster>/<vmid>) and the groups it attaches; one role per corosync
// cluster. Was pve-reporting (migrated by migratePveRoleType).
export type PveClusterConfig = Omit<PveCluster, 'id' | 'name' | 'agent'> & { cluster: string };

export interface PveClusterRole {
  _id: string;
  type: 'pve-cluster';
  name: string;
  carrier: RoleCarrier;
  config: PveClusterConfig;
  createdAt: Date;
}

// pbs-primary / pbs-offsite: the main PBS of the backups and the secondary one that copies them. Kept in the settings of
// the backups (pbs, pbs-remote), shown as roles once connected (settingsRoles in roles.ts): never in the roles collection.
export interface PbsPrimaryRole {
  _id: 'pbs-primary';
  type: 'pbs-primary';
  name: string;
  carrier: RoleCarrier;
  config: PbsSettings;
  createdAt: Date;
}

export interface PbsOffsiteRole {
  _id: 'pbs-offsite';
  type: 'pbs-offsite';
  name: string;
  carrier: RoleCarrier;
  config: PbsRemoteSettings;
  createdAt: Date;
}

// omada-controller: the Open API of an Omada controller, reached at url with an application of the controller in client
// mode (client_credentials). One role per site read (homelab#360): the same controller is declared once for each site of
// the homelab it manages. fingerprint: SHA-256 of its certificate, pinned (self-signed by default); "": the system CAs.
// omadaSite: the site of the controller this role reads, its id or its name (as typed or picked, matched without case);
// siteId: the site of the homelab its equipments belong to. A role stored before #360 has neither: it reads nothing until
// edited.
export interface OmadaControllerConfig {
  url: string;
  fingerprint: string;
  clientId: string;
  clientSecret: string;
  omadaSite?: string;
  siteId?: string;
}

export interface OmadaControllerRole {
  _id: string;
  type: 'omada-controller';
  name: string;
  carrier: RoleCarrier;
  config: OmadaControllerConfig;
  createdAt: Date;
}

// log-server: a VictoriaLogs the hosts send their journals to in syslog (option log_forward of the standardisation) and
// the hub reads through its HTTP API (logs.ts). url: the query API; address (the first private IP of its host when
// absent), port and protocol: where the hosts send. username / password: basic authentication of the API, when a proxy
// in front of it asks for one. silentHours: a host that manages the option and sent nothing for that long is a drift
// (0: not watched). dockerPort: where the collectors of the containers send, in syslog TCP (homelab#346); absent: the
// TCP listener of the server that tags its lines source=docker (read in its flags).
export const LOG_PROTOCOLS = ['tcp'] as const;
export type LogProtocol = (typeof LOG_PROTOCOLS)[number];
export interface LogServerConfig {
  url: string;
  address?: string;
  port: number;
  protocol: LogProtocol;
  username: string;
  password: string;
  silentHours: number;
  dockerPort?: number;
}

export interface LogServerRole {
  _id: string;
  type: 'log-server';
  name: string;
  carrier: RoleCarrier;
  config: LogServerConfig;
  createdAt: Date;
}

// What the hub knows of an Omada controller (collection `omada`, one document per omada-controller role, _id = role id):
// the site of the role (sites: that one only, as the controller names it) and its devices and VPNs as read at the last poll.
export interface OmadaDevice {
  mac: string; // normalised: AA:BB:CC:DD:EE:FF
  name: string;
  type: EquipmentType;
  model: string;
  ip?: string;
  firmware: string;
  connected: boolean;
  cpu?: number; // % of use
  mem?: number;
  siteId: string; // Omada site
  lastSeen?: number;
}

// A site-to-site IPsec VPN of an Omada site (homelab#261): the networks it carries, as configured (CIDR, network
// address), and whether the controller has security associations for it in and out (tunnel established).
export interface OmadaVpn {
  id: string; // id of the configuration
  siteId: string; // Omada site
  name: string;
  enabled: boolean;
  remoteIp?: string;
  localSubnets: string[];
  remoteSubnets: string[];
  established: boolean;
  missedPolls?: number; // consecutive polls without it established, 0 when it is
}

export interface OmadaStateDoc {
  _id: string;
  omadacId?: string;
  sites: { id: string; name: string }[];
  devices: OmadaDevice[];
  // absent: never read (a controller polled before #261, or the VPN routes failed: vpnError)
  vpns?: OmadaVpn[];
  vpnError?: string;
  polledAt?: Date;
  pollError?: string;
}

// esphome (homelab#352, #358): one role per site, carried by the hub. brokerId: the one mqtt-broker role that carries the
// detection of the ESPHome devices of the site (esphome.ts); siteId: the site of the devices found on it (a broker of a
// site that runs on another, as the one of jarsay at vouille, is fine). One role per site, one role per broker.
// silentHours: an ESP online whose logs are on and that sent no line for that long is mute (0: not watched; absent:
// ESPHOME_SILENT_HOURS).
export interface EsphomeConfig {
  siteId: string;
  brokerId: string;
  silentHours?: number;
}

export interface EsphomeRole {
  _id: string;
  type: 'esphome';
  name: string;
  carrier: HubCarrier;
  config: EsphomeConfig;
  createdAt: Date;
}

// home-assistant (homelab#361): a Home Assistant fed by MQTT discovery, carried by the hub. brokerId: the mqtt-broker role
// its MQTT integration is connected to (one Home Assistant role per broker); mode full: the whole homelab, site: only the
// hosts and equipments of siteId (and the commands they take). groupBySite: full mode only, a device per site under the root.
export interface HomeAssistantConfig {
  brokerId: string;
  mode: 'full' | 'site';
  siteId?: string;
  topic: string; // prefix of the state / command topics
  discoveryPrefix: string;
  publicUrl: string; // link to the UI in Home Assistant ("Visit"); empty: the hub URL of the agent settings
  publication: HaPublication; // devices and entities published
  // level of detail of before homelab#448, converted at start (migrateHaSettings)
  detail?: HaDetail;
  groupBySite?: boolean;
}

export interface HomeAssistantRole {
  _id: string;
  type: 'home-assistant';
  name: string;
  carrier: HubCarrier;
  config: HomeAssistantConfig;
  createdAt: Date;
}

// An ESPHome device as its broker shows it (collection `esphome`, _id = <broker>/<unique_id>): its LWT
// (esphome/<id>/LWT), what it publishes in esphome/<id>/info (retained, JSON) and its log level (esphome/<id>/log_level).
// Kept when it is no longer seen: lastSeenAt tells since when.
export interface EsphomeSubDevice {
  id: string;
  name?: string;
  // the tags of the drivers of the sub-device: a log line with one of them is its own
  tags?: string[];
}
export interface EsphomeInfo {
  name?: string;
  ip?: string;
  mac?: string;
  version?: string;
  devices?: EsphomeSubDevice[];
}
export interface EsphomeDeviceDoc {
  _id: string;
  brokerId: string;
  uniqueId: string;
  // online / offline (null: no LWT seen, only its info)
  lwt: 'online' | 'offline' | null;
  lwtAt?: Date;
  info?: EsphomeInfo;
  infoAt?: Date;
  // the info payload is not JSON, or not the expected shape
  infoError?: string;
  level?: string;
  levelAt?: Date;
  // its lines (esphome/<id>/logs) are forwarded to the log server (set once it is an equipment); the last one received
  // (written every few minutes, for the mute detection across a restart of the hub)
  logs?: boolean;
  logsAt?: Date;
  lastLineAt?: Date;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

export type RoleDoc = MqttBrokerRole | PveClusterRole | PbsPrimaryRole | PbsOffsiteRole | OmadaControllerRole | LogServerRole | EsphomeRole | HomeAssistantRole;
// a role carried by a host or an equipment (every type but the ones of the hub)
export type CarriedRoleDoc = Exclude<RoleDoc, EsphomeRole | HomeAssistantRole>;
// the ones of the roles collection
export type StoredRoleDoc = MqttBrokerRole | PveClusterRole | OmadaControllerRole | LogServerRole | EsphomeRole | HomeAssistantRole;

// Role of a host as stored before the roles were the hub's (hosts[].roles, migrated by migrateHostRoles).
export interface LegacyHostRole extends MqttBrokerConfig {
  id: string;
  type: 'mqtt-broker';
  name: string;
}

// A broker as the probes use it: a mqtt-broker role with its address resolved ('' when its host has none yet).
export interface MqttBroker {
  id: string;
  name: string;
  url: string; // mqtt://host:1883, mqtts://...
  username: string;
  password: string;
  tls?: MqttTls;
  hostId: ObjectId;
}

// --- Equipment (what has no agent: network gear, gateways, home automation modules; see equipments.ts) ---

export const EQUIPMENT_TYPES = ['gateway', 'switch', 'ap', 'coordinator', 'bridge', 'iot', 'other'] as const;
export type EquipmentType = (typeof EQUIPMENT_TYPES)[number];

// manual: typed in the interface; the others are kept up to date by the synchronisation of their source (#231)
export const EQUIPMENT_SOURCES = ['manual', 'omada', 'esphome'] as const;
export type EquipmentSource = (typeof EQUIPMENT_SOURCES)[number];

// What an automatic source reports of an equipment, written by its synchronisation: its native checks (connected,
// firmware...). They make the connection domain of the equipment; unknown once syncedAt is too old.
export interface EquipmentNative {
  syncedAt: Date;
  checks: { key: string; label: string; level: AlertLevel; reason?: string }[];
}

// CPU and memory load of an equipment at a poll of its source, kept 48 h (homelab#452).
export interface EquipmentMetricDoc {
  _id?: ObjectId;
  equipmentId: ObjectId;
  sampledAt: Date;
  cpu?: number;
  mem?: number;
}

export interface EquipmentDoc {
  _id: ObjectId;
  siteId?: string;
  name: string;
  type: EquipmentType;
  ip?: string;
  source: EquipmentSource;
  externalId?: string; // id of the equipment in its source (MAC for Omada, <broker>/<unique_id>[/<sub-device>] for ESPHome); absent for a manual one
  // upstream equipment: shown on the page, later the probable cause of a failure; never hides a probe
  uplinkId?: ObjectId;
  native?: EquipmentNative;
  createdAt: Date;
}

// Local policy of a host (/etc/homelab-agent/policy.json), reported by its agent; the hub cannot change it.
// file "": no policy, the agent accepts everything. pinnedPbs: PBS recorded at the first backup (pinFile).
export interface HostPolicy {
  file: string;
  invalid: boolean;
  agentInstall: boolean;
  deny: string[];
  pbsFingerprints: string[];
  pinPbs: boolean;
  pinnedPbs: string;
  pinFile: string;
}
