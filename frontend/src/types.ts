export interface Container {
  id: string;
  shortId: string;
  name: string;
  image: string;
  status: string;
  running: boolean;
  ports: string[];
  publishedPorts: Array<{ hostPort: number; containerPort: number; hostNetwork?: boolean }>;
  workingDir: string;
  binds: Array<{ source: string; destination: string }>;
  restartPolicy: string;
  startedAt: string;
  created: string;
}

export interface SystemMetrics {
  cpu_percent: number;
  memory_total_bytes: number;
  memory_used_bytes: number;
  memory_percent: number;
  disk_total_bytes: number;
  disk_used_bytes: number;
  disk_percent: number;
  uptime_seconds: number;
  gpus: GpuMetric[];
  container_count: number;
  container_status: Record<string, number>;
  image_count: number;
  volume_count: number;
}

export interface GpuMetric {
  index: number;
  name: string;
  utilization_percent: number | null;
  vram_used_mb: number | null;
  vram_total_mb: number | null;
  temperature_celsius: number | null;
  power_draw_watts: number | null;
}

export interface ContainerStats {
  cpu_percent: number;
  memory_usage_bytes: number;
  memory_percent: number;
  network_rx_bytes: number;
  network_tx_bytes: number;
  block_read_bytes: number;
  block_write_bytes: number;
  vram_usage_bytes: number;
  vram_percent: number;
  memory_usage_combined: number;
  memory_percent_combined: number;
}

export interface PortBinding {
  hostPort: string;
  containerPort: string;
  protocol: string;
}

export interface ContainerDetail {
  id: string;
  shortId: string;
  name: string;
  image: string;
  status: string;
  running: boolean;
  ports: Record<string, Array<{ HostIp: string; HostPort: string }> | null> | null;
  // The CONFIGURED bindings: unlike `ports`, they are still there when the container
  // is stopped, which is precisely when the published port needs to be changed.
  portBindings: PortBinding[];
  restartPolicy: string;
  startedAt: string;
  created: string;
  command: string[];
  env: string[];
  mounts: Array<{ type: string; source: string; destination: string }>;
}

export interface HistoryPoint {
  time: string;
  cpu: number;
  memory: number;
  disk: number;
  gpu: number;
  [key: string]: number | string;
}

export interface ContainerHistoryPoint {
  time: string;
  cpu_percent: number;
  memory_percent: number;
  network_rx_bytes: number;
  network_tx_bytes: number;
  [key: string]: number | string;
}

export type View = 'gb10' | 'cluster' | 'dashboard' | 'container-detail' | 'dgx' | 'apps';

export type Gb10SettingKey =
  | 'gpuClockLimitMhz'
  | 'gpuPersistenceMode'
  | 'swapDisabled'
  | 'vmSwappiness'
  | 'thermalMonitor'
  | 'cpuBigCoreMaxMhz';

export type Gb10SettingState = 'ok' | 'pending' | 'failed' | 'skipped' | 'diverged' | 'unverified' | 'unset';

export interface Gb10Status {
  state: Gb10SettingState;
  message: string;
}

export interface Gb10Desired {
  version: number;
  updatedAt: string;
  gpuClockLimitMhz: number | null;
  gpuPersistenceMode: boolean;
  swapDisabled: boolean;
  vmSwappiness: number;
  thermalMonitor: boolean;
  cpuBigCoreMaxMhz: number | null;
}

export interface Gb10Actual {
  gpuPersistenceMode: boolean | null;
  gpuClockCurrentMhz: number | null;
  gpuClockApplicationsMhz: number | null;
  gpuClockMaxMhz: number | null;
  gpuTemperatureCelsius: number | null;
  gpuPowerDrawWatts: number | null;
  swapTotalBytes: number | null;
  swapUsedBytes: number | null;
  vmSwappiness: number | null;
  thermalMonitor: boolean | null;
  cpuBigCores: string | null;
  cpuBigCoreMaxMhz: number | null;
  cpuBigCoreCurrentMhz: number | null;
  cpuBigCoreHwMaxMhz: number | null;
}

export interface Gb10State {
  desired: Gb10Desired;
  actual: Gb10Actual;
  status: Record<Gb10SettingKey, Gb10Status>;
  lastApply: unknown;
  pipelineInstalled: boolean;
}

export interface AppSummary {
  id: string;
  label: string;
  detected: boolean;
  reason: string;
  containerName: string;
  containerRunning: boolean;
  projectDir: string;
}

export interface AppCmdlineKnownFlag {
  flag: string;
  label: string;
  why: string;
  danger: string | null;
}

export interface AppState {
  id: string;
  label: string;
  detected: boolean;
  containerName: string;
  containerRunning: boolean;
  projectDir: string;
  composeFile: string;
  cmdline: {
    raw: string;
    flags: string[];
    known: AppCmdlineKnownFlag[];
  };
  env: Record<string, string>;
  scripts: Array<{ name: string; enabled: boolean; note: string | null }>;
}

export interface DiffLine {
  kind: 'context' | 'removed' | 'added';
  line: number | null;
  text: string;
}

export interface RestartInfo {
  kind: 'restart' | 'recreate' | 'none';
  containerName?: string;
  command?: string;
  cwd?: string;
  cost?: string;
}

export interface PreviewResult {
  token: string;
  file: string;
  summary: string;
  diff: DiffLine[];
  warnings: string[];
  restart: RestartInfo;
}

export interface Insight {
  id: string;
  severity: 'high' | 'medium' | 'low';
  target: string;
  title: string;
  why: string;
  action: null | { kind: 'app'; appId: string };
}

export interface OpencodeModel {
  id: string;
  name: string;
  context: number;
  output: number;
  servedByOllama: boolean;
}

export interface OpencodeOllamaInfo {
  reachable: boolean;
  contextLength: number | null;
  installed: string[];
}

export interface OpencodeCompaction {
  auto: boolean;
  prune: boolean;
  threshold: number;
  reserved: number;
  strategy: 'summarize' | 'truncate';
  preserveRecentMessages: number;
  preserveSystemPrompt: boolean;
}

export interface OpencodeSkillSources {
  paths: string[];
  urls: string[];
}

export interface OpencodeAgentsFile {
  path: string;
  exists: boolean;
  lines: number;
}

export interface OpencodeState {
  id: string;
  label: string;
  detected: boolean;
  reason: string;
  containerName: string | null;
  containerRunning: boolean;
  projectDir: string;
  configFile: string;
  model: string;
  models: OpencodeModel[];
  ollama: OpencodeOllamaInfo;
  compaction: OpencodeCompaction;
  skills: OpencodeSkillSources;
  instructions: string[];
  agentsFile: OpencodeAgentsFile;
}

export interface SkillRoot {
  id: string;
  path: string;
  exists: boolean;
}

export interface SkillEntry {
  name: string;
  description: string;
  root: string;
  path: string;
  file: string;
  enabled: boolean;
  symlink: string | null;
  duplicateIn: string[];
  lines: number;
}

export interface SkillDetail extends SkillEntry {
  content: string;
}

export interface SkillsListResponse {
  roots: SkillRoot[];
  skills: SkillEntry[];
}

export interface ClaudeCodeSettingsFile {
  name: string;
  path: string;
  exists: boolean;
  values: Record<string, unknown>;
}

export interface ClaudeCodePluginInstalled {
  id: string;
  scope: string;
  version: string;
  installedAt: string;
  installPath: string;
}

export interface ClaudeCodePlugins {
  installed: ClaudeCodePluginInstalled[];
  marketplaces: string[];
  enabled: Record<string, boolean>;
}

export interface ClaudeCodeMcp {
  configured: unknown[];
  note?: string;
  pendingAuth?: string[];
}

export interface ClaudeCodeHooks {
  present: boolean;
  files: string[];
}

export interface MachineGpu {
  index: number;
  name: string;
  uuid: string | null;
  serial: string | null;
  vbios: string | null;
  memoryTotalMb: number | null;
}

export interface MachineNetworkInterface {
  name: string;
  mac: string | null;
  state: string;
  addresses: string[];
  isDefault: boolean;
}

export interface MachineInfo {
  vendor: string | null;
  model: string | null;
  boardVendor: string | null;
  chassisVendor: string | null;
  bios: { vendor: string | null; version: string | null } | null;
  serials: { product: string | null; board: string | null; dgx: string | null };
  platform: {
    name: string | null;
    prettyName: string | null;
    swBuild: string | null;
    otaVersion: string | null;
    otaDate: string | null;
    commit: string | null;
    platform: string | null;
  } | null;
  chip: { name: string; gpus: MachineGpu[] } | null;
  os: { arch: string | null; kernel: string | null; distro: string | null } | null;
  network: { defaultInterface: string | null; interfaces: MachineNetworkInterface[] } | null;
  sources: { dmi: boolean; dgxRelease: boolean; hostSys: boolean; gpu: boolean };
}

export interface UpdatesSummary {
  total: number;
  security: number;
  esmEnabled: boolean;
  source: string;
  checkedAt: string;
}

export interface UpdatePackage {
  name: string;
  current: string;
  candidate: string;
  origin: string;
  arch: string;
}

export interface UpdatesState {
  summary: UpdatesSummary | null;
  packages: UpdatePackage[];
  packagesGeneratedAt: string | null;
  pipelineInstalled: boolean;
  note: string | null;
}

export interface ClaudeCodeState {
  id: string;
  label: string;
  detected: boolean;
  reason: string;
  containerName: string | null;
  containerRunning: boolean;
  projectDir: string;
  skillsCount: number;
  skillsRoots: SkillRoot[];
  settingsFiles?: ClaudeCodeSettingsFile[];
  editableKeys?: string[];
  plugins?: ClaudeCodePlugins;
  mcp?: ClaudeCodeMcp;
  hooks?: ClaudeCodeHooks;
}

export interface ThermalFan {
  id: string;
  name: string;
  rpm: number | null;
  level: number | null;
  maxLevel: number | null;
}

export interface ThermalZone {
  id: string;
  name: string;
  label: string;
  tempC: number | null;
  criticalC: number | null;
}

export interface ThermalInfo {
  fans: ThermalFan[];
  zones: ThermalZone[];
  firmware: {
    biosVersion: string | null;
    biosDate: string | null;
    uefiCapsuleVersion: string | null;
    ecVersion: string | null;
  };
}

export interface StoragePartition {
  name: string;
  sizeBytes: number | null;
  mountPoint: string | null;
  fsType: string | null;
  totalBytes: number | null;
  usedBytes: number | null;
  freeBytes: number | null;
}

export interface StorageDisk {
  name: string;
  model: string | null;
  serial: string | null;
  firmware: string | null;
  technology: string | null;
  interface: string | null;
  maxInterface: string | null;
  removable: boolean;
  tempC: number | null;
  sizeBytes: number;
  freeBytes: number | null;
  partitions: StoragePartition[];
  // NVMe SMART snapshot from the host's nvme-smart.timer; null without it.
  health: DiskHealth | null;
}

export interface DiskHealth {
  status: 'ok' | 'warning' | 'critical';
  reasons: string[];
  criticalWarning: number | null;
  availableSparePct: number | null;
  spareThresholdPct: number | null;
  percentUsed: number | null;
  powerCycles: number | null;
  powerOnHours: number | null;
  unsafeShutdowns: number | null;
  mediaErrors: number | null;
  errorLogEntries: number | null;
  warningTempMinutes: number | null;
  criticalTempMinutes: number | null;
  temperatureC: number | null;
  bytesRead: number | null;
  bytesWritten: number | null;
  source: string | null;
  generatedAt: string | null;
  stale: boolean;
}

export interface DiskUsageItem {
  category: 'docker' | 'models' | 'home' | 'system';
  label: string;
  path: string | null;
  bytes: number;
}

export interface DiskUsage {
  fsTotalBytes: number | null;
  fsUsedBytes: number | null;
  items: DiskUsageItem[];
  measuredAt: string | null;
  stale: boolean;
}

export interface StorageInfo {
  disks: StorageDisk[];
  smart: { installed: boolean; tools: string[] };
  usage?: DiskUsage | null;
}

export interface MemorySegment {
  kind: 'gpu' | 'other' | 'cache' | 'free';
  label: string;
  bytes: number;
}

export interface MemoryInfo {
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  freeBytes: number;
  reclaimableBytes: number;
  cachedBytes: number;
  shmemBytes: number | null;
  swapTotalBytes: number | null;
  swapUsedBytes: number | null;
  gpuProcesses: { pid: number; name: string; container: string | null; gpuBytes: number }[];
  segments: MemorySegment[];
  topProcesses: { pid: number; name: string | null; rssBytes: number }[];
  dropCaches: {
    pending: boolean;
    stuck: boolean;
    last: {
      id: string | null;
      at: string | null;
      status: string | null;
      detail: string | null;
      dryRun: boolean;
      freedBytes: number | null;
    } | null;
  };
}

export interface HealthCheck {
  group: string;
  id: string;
  label: string;
  status: 'ok' | 'warning' | 'critical' | 'unknown';
  value: string;
  detail: string | null;
}

export interface HealthInfo {
  checks: HealthCheck[];
  snapshot: { installed: boolean; generatedAt: string | null; stale: boolean };
}

export interface FirmwareInfo {
  connectx: { model: string; hcaType: string | null; boardId: string | null; firmware: string; devices: string[]; interfaces: string[] }[];
  fwupd: {
    name: string | null;
    vendor: string | null;
    version: string | null;
    plugin: string | null;
    update: { version: string | null; summary: string | null; urgency: string | null } | null;
  }[] | null;
  pendingFirmware: number;
  packages: { name: string; version: string }[] | null;
  snapshotInstalled: boolean;
  generatedAt: string | null;
}

export type HistoryField =
  | 'cpu' | 'mem' | 'swap' | 'gpuUtil' | 'gpuTemp' | 'gpuPower' | 'gpuClock' | 'hotC' | 'netRx' | 'netTx' | 'diskR' | 'diskW';

export interface HistoryInfo {
  range: '1h' | '6h' | '24h' | '7d';
  start: number;
  end: number;
  step: number;
  samples: number;
  oldest: number | null;
  points: ({ t: number } & Record<string, number | null>)[];
  summary: Record<HistoryField, { avg: number; max: number } | null>;
}

export interface AuditEntry {
  t: number;
  action: string;
  target: string | null;
  method: string;
  path: string;
  status: number;
  ok: boolean;
  ms: number;
  detail: Record<string, string | number | boolean | null> | null;
  error: string | null;
  client: string | null;
}

export interface RebootStatus {
  pending: boolean;
  stuck: boolean;
  waiting: boolean;
  last: {
    id: string | null;
    status: 'waiting' | 'rebooting' | 'cancelled' | 'skipped' | 'failed' | 'done';
    detail: string | null;
    updatedAt: string | null;
    waitedS: number | null;
    dryRun: boolean;
    gpu: { util: number | null; tempC: number | null; powerW: number | null } | null;
  } | null;
}

export interface ClusterStatus {
  hostname: string | null;
  metrics: Record<'cpuPercent' | 'memTotalBytes' | 'memUsedBytes' | 'gpuPercent' | 'gpuTempC' | 'gpuPowerW' | 'uptimeSeconds', number | null>;
  ports: {
    port: string;
    up: boolean;
    interfaces: {
      name: string;
      rdmaDevice: string | null;
      up: boolean;
      speedMbps: number | null;
      mtu: number | null;
      addresses: string[];
      rdmaActive: boolean;
      rates: Record<'ethRx' | 'ethTx' | 'rdmaRx' | 'rdmaTx', number | null>;
    }[];
  }[];
  workloads: { engine: string; model: string | null; name?: string | null; nodes: number | null; rank: number | null; role: string | null; container: string | null }[];
  problems: { label: string; status: 'warning' | 'critical'; value: string }[];
  power: { kind: 'reboot' | 'poweroff'; state: string | null; detail: string | null; ageSeconds: number | null } | null;
}

export interface ClusterNode {
  address: string;
  ok: boolean;
  error: string | null;
  status: ClusterStatus | null;
}

export interface ClusterInfo {
  configured: boolean;
  linkDetected: boolean;
  problems: string[];
  nodes: ClusterNode[];
  checks: Omit<HealthCheck, 'group'>[];
  spanning: { engine: string; model: string | null; name: string | null; nodes: number | null; members: { host: string; role: string | null; container: string | null }[] }[];
}
