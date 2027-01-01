export type AgentId = 'hermes-agent' | 'zeroclaw' | 'openclaw' | 'picoclaw';

export type AgentStatus = 'running' | 'stopped' | 'restarting' | 'not_installed' | 'detected_local' | 'error';

export interface AgentInfo {
  id: AgentId;
  name: string;
  tagline: string;
  framework: string;
  language: string;
  defaultPort: number;
  dockerImage: string;
  status: AgentStatus;
  containerId?: string;
  containerName?: string;
  version: string;
  memoryUsageMb: number;
  cpuUsagePct: number;
  uptimeSeconds: number;
  uptimeHistory: number[]; // 0 or 1
  latencyHistory: number[]; // ms
  avgLatencyMs: number;
  uptimePct: number;
  description: string;
  capabilities: string[];
  docsUrl: string;
  repoUrl: string;
  failbackStatus?: 'active' | 'configured' | 'standby' | 'disabled' | 'unsupported';
  failbackCapability?: string;
}

export type LLMProvider = 
  | 'openai' 
  | 'anthropic' 
  | 'gemini' 
  | 'deepseek' 
  | 'groq' 
  | 'mistral' 
  | 'ollama' 
  | 'openrouter'
  | 'custom';

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'extended';

export type SandboxMode = 'docker_isolated' | 'host_restricted' | 'read_only' | 'unrestricted';

export type MemoryBackend = 'everos' | 'sqlite' | 'chroma' | 'redis' | 'markdown';

export interface ModelConfig {
  provider: LLMProvider;
  model: string;
  apiKey: string;
  baseUrl?: string;
  useProxy?: boolean;
  temperature: number;
  reasoningEffort: ReasoningEffort;
  maxTokens: number;
  contextWindow: number;
  topP: number;
}

export interface ChannelConfig {
  telegram: {
    enabled: boolean;
    botToken: string;
    allowedUsers: string;
    mode: 'polling' | 'webhook';
    webhookUrl?: string;
  };
  discord: {
    enabled: boolean;
    botToken: string;
    clientId: string;
    guildIds: string;
    allowedUsers?: string;
    allowAllUsers?: boolean;
    allowedRoles?: string;
    allowedChannels?: string;
    freeResponseChannels?: string;
    homeChannel?: string;
    requireMention?: boolean;
    autoThread?: boolean;
    ignoreNoMention?: boolean;
    proxy?: string;
    commandSyncPolicy?: string;
    targetEnvFile?: string;
    webhookUrl?: string;
  };
  slack: {
    enabled: boolean;
    botToken: string;
    appToken: string;
    signingSecret: string;
    socketMode: boolean;
  };
  whatsapp: {
    enabled: boolean;
    sessionId: string;
    webhookUrl: string;
  };
  matrix: {
    enabled: boolean;
    homeserver: string;
    accessToken: string;
    roomIds: string;
  };
  webhook: {
    enabled: boolean;
    port: number;
    authToken: string;
    corsOrigin: string;
  };
}

export interface SystemPromptConfig {
  preset: 'engineer' | 'researcher' | 'devops' | 'edge_assistant' | 'custom';
  systemPrompt: string;
  agentName: string;
  personaName: string;
  language: string;
  autoFormatCode: boolean;
}

export interface SecurityConfig {
  sandboxMode: SandboxMode;
  allowedDirectories: string[];
  blockNetworkAccess: boolean;
  maxExecutionTimeSec: number;
  requireApprovalForCommands: boolean;
  securityProfileFile: string;
}

export interface StorageConfig {
  memoryBackend: MemoryBackend;
  dbPath: string;
  autoSummarizeInterval: number;
  maxHistoryTurns: number;
  vectorDbUrl?: string;
  embeddingProvider?: string;
  embeddingBaseUrl?: string;
  embeddingApiKey?: string;
  embeddingModel?: string;
  embeddingCacheSizeMb?: number;
  hybridAlpha?: number;
  collectionName?: string;
  redisPrefix?: string;
  ttlSeconds?: number;
  syncWithEverOS?: boolean;
  autoPrune?: boolean;
}

export interface MoAConfig {
  enabled: boolean;
  proposerModels: string[];
  aggregatorModel: string;
  rounds: number;
  temperatureSpread: number;
  consensusThreshold: number;
  providerMapping?: Record<string, string>; // Maps model identifier to provider alias (e.g., 'local-ollama', 'remote-openrouter', 'remote-openai', 'remote-anthropic')
  providerEndpoints?: Record<string, string>; // Custom endpoint overrides per alias
  proposerEndpoints?: Record<string, string>; // Optional endpoint overrides per proposer model
}

export interface FallbackConfig {
  enabled: boolean;
  targetAgentId?: AgentId;
  strategy: 'on_offline' | 'on_error' | 'on_latency';
  latencyThresholdMs?: number;
  fallbackProvider?: LLMProvider | string;
  fallbackModel?: string;
  provider?: LLMProvider | string;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  useProxy?: boolean;
  providerMapping?: Record<string, string>;
}

export type GatewayMode = 'local' | 'remote' | 'gateway' | string;

export interface GatewayConfig {
  mode: GatewayMode;
  port?: number;
  bind?: string;
  auth?: {
    mode?: string;
    token?: string;
  };
  allowUnconfigured?: boolean;
  onboardedAt?: string;
}

export interface GatewayOnboardingStatus {
  checked: boolean;
  modeExists: boolean;
  needsSetup: boolean;
  validationFailed?: boolean;
  clobbered?: boolean;
  mode?: string;
  port?: number;
  bind?: string;
  autoOnboarded?: boolean;
  missingFiles?: string[];
  containerLogBlocked?: boolean;
  message: string;
  lastCheckedAt?: string;
  error?: string;
}

export interface AgentFullConfig {
  agentId: AgentId;
  version: string;
  schemaVersion?: 'v1' | 'v2' | string;
  openclawFormatVersion?: 'v1' | 'v2';
  gateway?: GatewayConfig;
  model: ModelConfig;
  channels: ChannelConfig;
  system: SystemPromptConfig;
  security: SecurityConfig;
  storage: StorageConfig;
  moa: MoAConfig;
  fallback: FallbackConfig;
  customEnv: Record<string, string>;
  providerMapping?: Record<string, string>;
}

export type ConfigFullConfig = AgentFullConfig;

export type PresetCategory = 'coding' | 'reasoning' | 'speed' | 'general' | 'moa' | 'custom';

export interface ModelPresetSnapshot {
  id: string;
  name: string;
  description: string;
  category: PresetCategory | string;
  isBuiltIn?: boolean;
  createdAt: string;
  updatedAt?: string;
  targetAgentId?: AgentId | 'all';
  tags?: string[];
  model: ModelConfig;
  moa?: MoAConfig;
  fallback?: FallbackConfig;
  system?: Partial<SystemPromptConfig>;
}

export interface SkillItem {
  id: string;
  name: string;
  category: 'web' | 'coding' | 'system' | 'git' | 'database' | 'memory' | 'media' | 'iot';
  description: string;
  version: string;
  author: string;
  installed: boolean;
  builtIn: boolean;
  requiresDocker: boolean;
  parameters: {
    name: string;
    type: string;
    description: string;
    required: boolean;
  }[];
  skillMdContent: string;
}

export interface AgentInstalledSkill {
  id: string;
  name: string;
  category: SkillItem['category'] | string;
  description: string;
  installedVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  author: string;
  source: 'built-in' | 'container' | 'registry' | 'custom';
  installPath: string;
  checksum?: string;
  installedAt: string;
  lastUpgradedAt?: string;
  lastReinstalledAt?: string;
  requiresDocker?: boolean;
  skillMdContent: string;
}

export interface MCPServerConfig {
  id: string;
  name: string;
  description: string;
  transport: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  enabled: boolean;
  category: string;
  status: 'connected' | 'disconnected' | 'testing';
  toolsProvided: string[];
  vendor?: string;
  isOfficial?: boolean;
  packageOrRepo?: string;
  sourceUrl?: string;
  docsUrl?: string;
  envRequirements?: {
    name: string;
    description: string;
    placeholder?: string;
    required?: boolean;
    defaultValue?: string;
  }[];
}

export interface DiscoveredContainer {
  id: string;
  name: string;
  image: string;
  status: 'running' | 'exited' | 'stopped' | 'created' | 'paused';
  state: string;
  created: string;
  ports: string;
  suggestedAgentId?: AgentId;
  matchReason?: string;
  confidence: 'high' | 'medium' | 'low';
  isBoundTo?: AgentId;
}

export interface DockerContainerStatus {
  id: string;
  name: string;
  image: string;
  status: 'running' | 'exited' | 'created' | 'paused';
  state: string;
  created: string;
  ports: { hostPort: number; containerPort: number }[];
  agentType?: AgentId;
  cpuPercent: number;
  memoryMb: number;
}

export interface DockerSystemInfo {
  dockerAvailable: boolean;
  daemonVersion: string;
  operatingSystem: string;
  totalContainers: number;
  runningContainers: number;
  socketPath: string;
  environment: 'docker_desktop' | 'linux_native' | 'cloud_container' | 'mock_simulation';
  simulated?: boolean;
  socketConnected?: boolean;
}

export interface ChatToolCall {
  id?: string;
  tool: string;
  args: Record<string, unknown>;
  result?: string;
  status?: 'running' | 'completed' | 'error';
  durationMs?: number;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'agent' | 'system';
  agentId: AgentId;
  content: string;
  timestamp: string;
  reasoningSteps?: string[];
  toolCalls?: ChatToolCall[];
  isStreaming?: boolean;
}

export type UpdateCategory = 'agent' | 'mcp' | 'skill';

export type UpdateStatus = 'up_to_date' | 'update_available' | 'checking' | 'updating' | 'error';

export interface VersionInfo {
  version: string;
  releaseDate: string;
  releaseNotes?: string;
  isLatest?: boolean;
  isCurrent?: boolean;
  channel?: 'stable' | 'beta' | 'nightly';
}

export interface SystemUpdateItem {
  id: string;
  name: string;
  category: UpdateCategory;
  targetId: string;
  currentVersion: string;
  latestVersion: string;
  availableVersions: VersionInfo[];
  status: UpdateStatus;
  lastChecked: string;
  description: string;
  packageOrImage: string;
  changelogSummary: string[];
  breakingChanges?: boolean;
  installCommand?: string;
  autoUpdateSupported?: boolean;
  dockerTag?: string;
  registryMatch?: boolean;
  buildHistory?: BuildHistoryItem[];
}

export interface BuildHistoryItem {
  id: string;
  version: string;
  timestamp: string;
  dockerTag: string;
  commitMessage?: string;
}

// ==========================================
// EverOS Memory Operating System (EverMind AI)
// ==========================================

export type EverOSMemoryType = 'fact' | 'preference' | 'case' | 'skill' | 'code_snippet' | 'conversation';

export interface EverOSMemoryItem {
  id: string;
  title: string;
  content: string; // Markdown content
  type: EverOSMemoryType;
  sourceBot: AgentId | 'user' | 'system';
  targetBots: (AgentId | 'all')[];
  tags: string[];
  relevanceScore?: number;
  bm25Score?: number;
  vectorScore?: number;
  filePath: string;
  createdAt: string;
  lastAccessed: string;
  accessCount: number;
}

export interface EverOSSkillItem {
  id: string;
  name: string;
  description: string;
  pattern: string;
  distilledFromCases: string[];
  confidence: number;
  timesApplied: number;
  sourceBot: AgentId;
  createdAt: string;
  executablePrompt: string;
}

export interface EverOSBotSyncConfig {
  enabled: boolean;
  namespace: 'global' | 'bot_isolated';
  autoRecordCases: boolean;
  mragInjection: boolean;
  maxContextTokens: number;
}

export interface EverOSConfig {
  enabled: boolean;
  serverUrl: string;
  apiKey?: string;
  storagePath: string;
  storageEngine: 'markdown_sqlite_lancedb';
  hybridMragAlpha: number; // 0.0 = BM25 keyword, 1.0 = LanceDB dense vector
  autoConsolidateCases: boolean;
  consolidationIntervalMin: number;
  sharedNamespace: boolean;
  botSync: Record<AgentId, EverOSBotSyncConfig>;
}

export type EverOSTomlStorageEngine = 'markdown_sqlite_lancedb' | 'markdown_sqlite' | 'markdown_only';
export type EverOSTomlLogLevel = 'debug' | 'info' | 'warning' | 'error';

export interface EverOSTomlConfig {
  server: {
    port: number;
    log_level: EverOSTomlLogLevel;
    storage_dir: string;
    storage_engine: EverOSTomlStorageEngine;
    hybrid_mrag_alpha: number;
    case_consolidation: boolean;
    consolidation_interval_min: number;
  };
  llm: {
    model: string;
    base_url: string;
    api_key: string;
  };
  embedding: {
    enabled: boolean;
    model: string;
    base_url: string;
    api_key: string;
    timeout_seconds: number;
    max_retries: number;
    batch_size: number;
  };
  rerank: {
    enabled: boolean;
    model: string;
    base_url: string;
    api_key: string;
    timeout_seconds: number;
    max_retries: number;
    batch_size: number;
    max_concurrent: number;
  };
  multimodal: {
    enabled: boolean;
    model: string;
    base_url: string;
    api_key: string;
    max_concurrency: number;
    file_uri_max_bytes: number;
    file_uri_allow_dirs: string[];
  };
}

export interface EverOSTomlApiKeyStatus {
  llm: boolean;
  embedding: boolean;
  rerank: boolean;
  multimodal: boolean;
}

export interface EverOSTomlConfigResponse {
  success: boolean;
  path: string;
  exists: boolean;
  isDirectoryError?: boolean;
  updatedAt: string | null;
  mountHostPath: string;
  mountContainerPath: string;
  config: EverOSTomlConfig;
  apiKeyStatus: EverOSTomlApiKeyStatus;
  rawToml: string;
  warnings?: string[];
  message?: string;
}

export interface EverOSTomlDiffLine {
  type: 'context' | 'add' | 'remove';
  line: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

export interface EverOSTomlDiffResponse {
  success: boolean;
  path: string;
  exists: boolean;
  currentToml: string;
  proposedToml: string;
  hasChanges: boolean;
  addedCount: number;
  removedCount: number;
  lines: EverOSTomlDiffLine[];
}

export interface McpToolInfo {
  name: string;
  description: string;
}

export interface McpProbeResponse {
  success: boolean;
  reachable: boolean;
  httpStatus: number | null;
  latencyMs: number;
  probedUrl: string;
  transportDetected: 'http' | 'sse' | null;
  message: string;
  protocolVersion?: string | null;
  serverInfo?: { name: string; version: string | null } | null;
  tools?: McpToolInfo[];
  toolsError?: string | null;
  checkedAt?: string;
}

export interface EverOSStats {
  status: 'healthy' | 'syncing' | 'offline';
  totalMemories: number;
  totalCases: number;
  consolidatedSkills: number;
  vectorEmbeddings: number;
  markdownFiles: number;
  hybridSearchLatencyMs: number | null;
  diskUsageMb: number;
  activeBots: number;
  lastSyncTime: string;
  sampleMode?: boolean;
  source?: string;
}

export interface EverosEndpointCheckResult {
  id: string;
  label: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  url: string;
  ok: boolean;
  status: number | null;
  latencyMs: number | null;
  error: string | null;
  responsePreview: unknown;
}

export interface EverosVerificationReport {
  success: boolean;
  overallStatus: 'healthy' | 'degraded' | 'offline';
  reachable: boolean;
  serverUrl: string;
  apiBase: string;
  checkedAt: string;
  reachableCount: number;
  totalEndpoints: number;
  avgLatencyMs: number | null;
  maxLatencyMs: number | null;
  error: string | null;
  endpoints: EverosEndpointCheckResult[];
}

export interface EverosGatewayLogEntry {
  id: string;
  timestamp: string;
  method: string;
  endpointPath: string;
  targetUrl: string;
  operation: string;
  ok: boolean;
  status: number | null;
  latencyMs: number;
  requestPayload: unknown;
  responsePayload: unknown;
  error: string | null;
}

export interface AgentTaskItem {
  id: string;
  title: string;
  description: string;
  agentId: AgentId | 'everos-daemon';
  status: 'running' | 'active' | 'monitoring' | 'idle';
  category: 'devops' | 'memory' | 'edge' | 'messaging' | 'coding' | 'security';
  startedAt: string;
  priority: 'high' | 'medium' | 'low';
}

export interface MemoryTaskRelationship {
  id: string;
  memoryId: string;
  taskId: string;
  weight: number; // 0.0 to 1.0 relationship affinity
  reason: string;
  accessFrequency: number;
  lastReinforced: string;
}

export type LLMHealthStatus = 'online' | 'missing_key' | 'invalid_key' | 'unreachable' | 'degraded' | 'checking';

export interface ProviderHealthReport {
  id: string;
  name: string;
  providerType: 'local' | 'cloud' | 'gateway';
  status: LLMHealthStatus;
  hasKey: boolean;
  requiresKey: boolean;
  latencyMs: number | null;
  endpoint: string;
  modelsCount: number;
  configuredInAgents: string[];
  isPrimaryFor?: string[];
  isFallbackFor?: string[];
  message: string;
  lastChecked: string;
}

export interface AgentFallbackHealth {
  agentId: string;
  agentName: string;
  isRunningOnFallback: boolean;
  isArmed: boolean;
  primaryProvider: string;
  primaryStatus: LLMHealthStatus;
  fallbackProvider: string;
  fallbackStatus: LLMHealthStatus;
  reason: string;
}

export interface LLMHealthReport {
  status: 'healthy' | 'degraded' | 'critical';
  uptime: number;
  timestamp: string;
  totalProviders: number;
  onlineCount: number;
  missingKeyCount: number;
  unreachableCount: number;
  providers: ProviderHealthReport[];
  fallbackAgents?: AgentFallbackHealth[];
}

export interface SparklineData {
  value: number;
  timestamp: number;
}

export interface LastKnownGoodConfigSnapshot {
  id?: string;
  agentId: AgentId;
  timestamp: string;
  displayTime: string;
  model: string;
  provider: string;
  config: AgentFullConfig;
  nativeContent?: string;
  format?: string;
  note?: string;
}



