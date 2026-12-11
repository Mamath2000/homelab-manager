//go:build !windows

package main

// Messages exchanged with the hub over the WebSocket (JSON text frames).

type Package struct {
	Name      string `json:"name"`
	Current   string `json:"current"`
	Candidate string `json:"candidate"`
	Repo      string `json:"repo"`
	Security  bool   `json:"security"`
}

type AptReport struct {
	CheckedAt      int64     `json:"checkedAt"`      // unix ms
	ListsUpdatedAt int64     `json:"listsUpdatedAt"` // unix ms, last successful apt update (0 = unknown)
	Upgradable     []Package `json:"upgradable"`
	Held           []string  `json:"held"`
	RebootRequired bool      `json:"rebootRequired"`
	RebootPkgs     []string  `json:"rebootPkgs"`
	// packages "apt-get autoremove" would remove (no longer needed dependencies, old kernels)
	Autoremovable []string `json:"autoremovable"`
	// upgradable packages that "apt-get upgrade --with-new-pkgs" keeps back (the upgrade needs to remove or
	// replace a package), and what "apt-get full-upgrade" would remove (empty when nothing is kept back)
	KeptBack           []string `json:"keptBack"`
	FullUpgradeRemoves []string `json:"fullUpgradeRemoves"`
	// automatic security updates (autoupgrade.go): real state, and what unattended-upgrade installed
	Auto          *AptAuto        `json:"auto,omitempty"`
	AutoInstalled []AutoInstalled `json:"autoInstalled"`
}

// AptAuto: unattended-upgrades on this host, whoever configured it.
type AptAuto struct {
	Package bool `json:"package"` // unattended-upgrades installed
	Enabled bool `json:"enabled"` // APT::Periodic::Unattended-Upgrade set: it runs every day
	Managed bool `json:"managed"` // the file of Homelab Manager is there
}

// AutoInstalled: a package upgraded (From set) or installed by unattended-upgrade.
type AutoInstalled struct {
	Name string `json:"name"`
	From string `json:"from,omitempty"`
	To   string `json:"to"`
	At   int64  `json:"at"` // unix ms, start of the run
}

// Docker compose stacks, discovered from the labels compose puts on its containers.
type DockerContainer struct {
	ID      string `json:"id"` // short id
	Name    string `json:"name"`
	State   string `json:"state"`  // running, exited, restarting, paused, created, dead
	Status  string `json:"status"` // "Up 3 hours (healthy)"
	Health  string `json:"health,omitempty"`
	ImageID string `json:"imageId"`
	// collector of the journals set up on the host (logcollect.go): created with its log settings, so its lines are sent
	LogFollowed *bool `json:"logFollowed,omitempty"`
}

type DockerService struct {
	Name       string            `json:"name"`
	Image      string            `json:"image"` // reference as written in the compose file
	Containers []DockerContainer `json:"containers"`
	// container with the project label but outside the compose file (created by another
	// container, as Nextcloud AIO does): named after the container, logs only
	External bool `json:"external,omitempty"`
}

type DockerStack struct {
	Name        string          `json:"name"`
	WorkingDir  string          `json:"workingDir"`
	ConfigFiles []string        `json:"configFiles"`
	EnvFiles    []string        `json:"envFiles"`
	Status      string          `json:"status"` // running | partial | stopped | down
	Services    []DockerService `json:"services"`
}

// Local state of an image reference used by a stack.
type DockerImage struct {
	Ref string `json:"ref"`
	ID  string `json:"id"` // image the tag currently points to ("" if absent)
	// digest of the registry manifest the local image was pulled from ("" for local builds)
	Digest string `json:"digest"`
	// every registry digest of the local image (Digest is the first one, kept for older hubs)
	Digests []string `json:"digests"`
	// built here by compose (labels of the image), for the check only
	Built bool `json:"-"`
}

type DockerReport struct {
	CheckedAt int64         `json:"checkedAt"` // unix ms
	Engine    string        `json:"engine"`
	Compose   string        `json:"compose"`
	Stacks    []DockerStack `json:"stacks"`
	Images    []DockerImage `json:"images"`
	// collector of the journals of the containers, while it is set up on the host (logcollect.go)
	LogCollect *LogCollectState `json:"logCollect,omitempty"`
}

// Result of a registry check: digest the tag points to on the registry.
type ImageCheck struct {
	Ref    string `json:"ref"`
	Digest string `json:"digest,omitempty"`
	Error  string `json:"error,omitempty"`
	// image built on the host: there is no registry to compare with
	Local bool `json:"local,omitempty"`
}

type DockerUpdates struct {
	CheckedAt int64        `json:"checkedAt"`
	Images    []ImageCheck `json:"images"`
}

// agent -> hub
type Outbound struct {
	Type    string    `json:"type"` // hello | apt_report | docker_report | docker_updates | job_log | job_done | jobs_known | rpc_result | backup_synced | backup_result | ha_backups | offsite_synced | offsite_report
	Version string    `json:"version,omitempty"`
	Info    *HostInfo `json:"info,omitempty"`
	// actions this agent can run, so that the hub only offers those
	Capabilities []string `json:"capabilities,omitempty"`
	// hello: local policy of the host (policy.go)
	Policy     *PolicyReport `json:"policy,omitempty"`
	BinaryHash string        `json:"binaryHash,omitempty"`
	// hello: version floor of the updates this agent accepts (release agents only, signature.go)
	MinVersion   string          `json:"minVersion,omitempty"`
	Report       *AptReport      `json:"report,omitempty"`
	Docker       *DockerReport   `json:"docker,omitempty"`
	Updates      *DockerUpdates  `json:"updates,omitempty"`
	HaBackups    *HaBackupReport `json:"haBackups,omitempty"`
	Ups          *UpsReport      `json:"ups,omitempty"`
	UpsGone      bool            `json:"upsGone,omitempty"` // ups_report: the UPS is no longer there, the hub forgets it
	HealthSystem *HealthSystem   `json:"healthSystem,omitempty"`
	HealthDisks  *HealthDisks    `json:"healthDisks,omitempty"`
	HealthSmart  *HealthSmart    `json:"healthSmart,omitempty"`
	HealthRaid   *HealthRaid     `json:"healthRaid,omitempty"`
	Offsite      *OffsiteReport  `json:"offsite,omitempty"`
	// hello: services found listening (roles.go); absent when the sockets cannot be listed, [] when none
	RoleCandidates *[]RoleCandidate `json:"roleCandidates,omitempty"`
	ReqID          string           `json:"reqId,omitempty"`
	Result         any              `json:"result,omitempty"`
	JobID          string           `json:"jobId,omitempty"`
	Data           string           `json:"data,omitempty"`
	ExitCode       int              `json:"exitCode,omitempty"`
	Error          string           `json:"error,omitempty"`
	// jobs_known: the jobs this agent has a record of (running, or result not acknowledged)
	Jobs []string `json:"jobs,omitempty"`
}

// hub -> agent
type Inbound struct {
	Type     string   `json:"type"` // run | rpc | backup_sync | backup_result_ack | job_done_ack | offsite_sync
	JobID    string   `json:"jobId"`
	Action   string   `json:"action"` // apt_update, apt_upgrade, docker_up...
	Packages []string `json:"packages,omitempty"`
	Sha256   string   `json:"sha256,omitempty"` // agent_update: expected hash of the new binary
	// docker actions: target stack and optional service
	Stack   string `json:"stack,omitempty"`
	Service string `json:"service,omitempty"`
	// rpc: request answered with rpc_result, outside the job queue
	ReqID string `json:"reqId,omitempty"`
	Op    string `json:"op,omitempty"` // docker_logs | docker_compose_file | docker_forget | setup_check | backup_database_check | db_restore_check | backup_estimate | nextcloud_discover | ups_command | pbs_detect | pbs_token | pbs_token_delete | pbs_mount | pbs_umount | pbs_mount_status | pbs_mount_check | pve_detect | pve_token | pve_token_delete | pve_guest_check | pve_node_check | tls_fingerprint | mqtt_dynsec_check | mqtt_log_tail | mqtt_dynsec_enable | mqtt_dynsec_reset | mqtt_anonymous_set | refresh | cert_install
	Tail  int    `json:"tail,omitempty"`
	// ping: address to ping and delay of the measure (ping.go)
	Host       string `json:"host,omitempty"`
	From       string `json:"from,omitempty"` // source address (ping -I), capability ping_from
	TimeoutSec int    `json:"timeoutSec,omitempty"`
	// tls_fingerprint: port of the service of this host whose certificate is read (Host: address of its URL)
	Port int `json:"port,omitempty"`
	// ups_command: NUT instant command (fixed list on the agent side)
	UpsCmd string `json:"upsCmd,omitempty"`
	// setup_apply / setup_check: modules of the standardisation and their parameters
	Setup *SetupSpec `json:"setup,omitempty"`
	// docker_log_collect: where the journals of the containers go (address "": collector removed, logcollect.go)
	LogCollect *LogCollectSpec `json:"logCollect,omitempty"`
	// mqtt_dynsec_enable / mqtt_dynsec_reset: the broker and, to enable, the certificates (dynsec_enable.go)
	Dynsec *DynsecEnable `json:"dynsec,omitempty"`
	// mqtt_anonymous_set: accept (true) or refuse (false) the connections without account
	Allowed *bool `json:"allowed,omitempty"`
	// apt_auto_set: automatic security updates on (true) or off (false)
	Enabled *bool `json:"enabled,omitempty"`
	// backup_sync: definition of the backups of this host; backup_run: the job to run
	Backup    *BackupSpec `json:"backup,omitempty"`
	BackupJob string      `json:"backupJob,omitempty"`
	// backup_database_check: the database job to check on the host (form of a backup job);
	// nextcloud_discover: its work directory only
	BackupKind string        `json:"backupKind,omitempty"`
	Database   *DatabaseDump `json:"database,omitempty"`
	// db_restore_check: name of the new database to test on the server of Database (#210)
	RestoreTarget string `json:"restoreTarget,omitempty"`
	// db_restore (job): the restore of a mounted dump into a new database
	DbRestore *DbRestoreSpec `json:"dbRestore,omitempty"`
	// backup_estimate: the directories and exclusions of the job form
	EstArchives []BackupArchive `json:"estArchives,omitempty"`
	EstExcludes []string        `json:"estExcludes,omitempty"`
	// backup_install: apt | docker
	Method string `json:"method,omitempty"`
	// pbs_token: user, token and rights to create on the PBS of this host (pbs_token_delete: to revoke)
	Pbs *PbsTokenSpec `json:"pbs,omitempty"`
	// pbs_mount: the snapshot to mount here and the volatile token (pbs_mount_check: the PBS address only)
	PbsMount *PbsMountSpec `json:"pbsMount,omitempty"`
	// pve_token: user, token and rights to create on the Proxmox VE cluster of this node (pve_token_delete: to revoke)
	Pve *PveTokenSpec `json:"pve,omitempty"`
	// pve_guest_check: ids of the CT of this node to inspect (read-only)
	PveVmids []int `json:"pveVmids,omitempty"`
	// pve_node_check: the other nodes of the cluster to inspect through ssh (read-only)
	PveNodes []string `json:"pveNodes,omitempty"`
	// agent_install: install the agent in a CT of this node (agent_install.go)
	Install *AgentInstallSpec `json:"install,omitempty"`
	// offsite_sync: the copy to this secondary PBS (offsite.go)
	Offsite *OffsiteSpec `json:"offsite,omitempty"`
	// refresh: info | apt | docker | ha_backups | ups; empty: all the agent can read
	Scopes       []string     `json:"scopes,omitempty"`
	HealthConfig HealthConfig `json:"healthConfig,omitempty"`
	// cert_install: the renewed client certificate (PEM), for the key of this agent (certrenew.go)
	Cert string `json:"cert,omitempty"`
}

// DbRestoreSpec: what the hub asks to restore. The dump is read from the PBS snapshot mounted on this
// host (one at a time, pbsmount.go): its path is found here, never given by the hub.
type DbRestoreSpec struct {
	Kind      string        `json:"kind"` // mongodb
	Database  *DatabaseDump `json:"database"`
	Source    string        `json:"source"` // database name in the dump
	Target    string        `json:"target"` // new database
	MountRoot string        `json:"mountRoot,omitempty"`
}
