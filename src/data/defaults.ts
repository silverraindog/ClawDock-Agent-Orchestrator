import { AgentFullConfig, AgentId, AgentInfo, MCPServerConfig, SkillItem } from '../types';
import { OPENCLAW_V2_CONFIG_DEFAULT } from './openclawSchema';

export const INITIAL_AGENTS: AgentInfo[] = [
  {
    id: 'hermes-agent',
    name: 'Hermes Agent',
    tagline: 'Modular autonomous coding and reasoning agent with persistent memory',
    framework: 'Nous Research / Python',
    language: 'Python 3.11',
    defaultPort: 8080,
    dockerImage: 'ghcr.io/nousresearch/hermes-agent:latest',
    status: 'running',
    containerId: 'c108a94fd32b',
    containerName: 'hermes-agent-core',
    version: 'v0.9.4',
    memoryUsageMb: 142.6,
    cpuUsagePct: 1.4,
    uptimeSeconds: 14230,
    uptimeHistory: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    latencyHistory: [142, 156, 138, 145, 162, 148, 155, 141, 139, 144, 150, 147, 152, 143, 146, 149, 151, 145, 140, 144],
    avgLatencyMs: 147,
    uptimePct: 100,
    description: 'Specialized for multi-step software engineering, code refactoring, test execution, and autonomous problem solving with persistent cross-session memory.',
    capabilities: ['Autonomous Coding', 'Bash Shell', 'SKILL.md Spec', 'Memory Graph', 'Multi-file Edits', 'Multi-channel Gateway'],
    docsUrl: 'https://github.com/nousresearch/hermes-agent',
    repoUrl: 'https://github.com/nousresearch/hermes-agent',
    failbackStatus: 'active',
    failbackCapability: 'Local Ollama & ZeroClaw Node',
  },
  {
    id: 'zeroclaw',
    name: 'ZeroClaw',
    tagline: 'Ultra-minimal Rust-based assistant for edge devices & low-RAM servers',
    framework: 'ZeroClaw Engine',
    language: 'Rust',
    defaultPort: 8081,
    dockerImage: 'zeroclaw/zeroclaw:latest',
    status: 'stopped',
    containerId: 'b94101e4aa22',
    containerName: 'zeroclaw-daemon',
    version: 'v0.4.1',
    memoryUsageMb: 14.8,
    cpuUsagePct: 0.2,
    uptimeSeconds: 0,
    uptimeHistory: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    latencyHistory: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    avgLatencyMs: 0,
    uptimePct: 0,
    description: 'Engineered for sub-15MB memory footprint. Runs effortlessly on edge devices, low-cost VPS instances, or embedded boards with zero overhead and instantaneous response.',
    capabilities: ['Sub-15MB RAM', 'Rust Safety', 'Async Runtime', 'REST & WS Daemon', 'Low-power Edge', 'Docker Ready'],
    docsUrl: 'https://github.com/zeroclaw/zeroclaw',
    repoUrl: 'https://github.com/zeroclaw/zeroclaw',
    failbackStatus: 'configured',
    failbackCapability: 'PicoClaw Standby Node',
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    tagline: 'Extensible multi-channel agent gateway with broad integration ecosystem',
    framework: 'OpenClaw Foundation',
    language: 'TypeScript / Node.js',
    defaultPort: 8082,
    dockerImage: 'openclaw/openclaw:latest',
    status: 'running',
    containerId: 'f77012bc091e',
    containerName: 'openclaw-hub',
    version: 'v1.2.0',
    memoryUsageMb: 88.2,
    cpuUsagePct: 0.9,
    uptimeSeconds: 3600,
    uptimeHistory: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    latencyHistory: [92, 105, 88, 95, 112, 98, 105, 91, 89, 94, 100, 97, 102, 93, 96, 99, 101, 95, 90, 94],
    avgLatencyMs: 98,
    uptimePct: 99.8,
    description: 'Central hub-and-spoke gateway daemon connecting 16+ chat platforms (Telegram, Discord, Slack, Matrix) to tool-using autonomous agent loops.',
    capabilities: ['16+ Chat Channels', 'Gateway Daemon', 'Agent Workspace', 'Tool Plugins', 'Multi-bot Routing'],
    docsUrl: 'https://github.com/openclaw/openclaw',
    repoUrl: 'https://github.com/openclaw/openclaw',
    failbackStatus: 'active',
    failbackCapability: 'Hermes Core Gateway & DeepSeek',
  },
  {
    id: 'picoclaw',
    name: 'PicoClaw',
    tagline: 'Sipeed ultra-lightweight Go assistant for RISC-V & embedded hardware',
    framework: 'Sipeed Edge Go',
    language: 'Go 1.22',
    defaultPort: 8083,
    dockerImage: 'sipeed/picoclaw:latest',
    status: 'running',
    containerId: 'e4991ac89b10',
    containerName: 'picoclaw-edge',
    version: 'v0.8.2',
    memoryUsageMb: 9.4,
    cpuUsagePct: 0.3,
    uptimeSeconds: 28400,
    uptimeHistory: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    latencyHistory: [42, 56, 38, 45, 62, 48, 55, 41, 39, 44, 50, 47, 52, 43, 46, 49, 51, 45, 40, 44],
    avgLatencyMs: 48,
    uptimePct: 100,
    description: 'Sipeed official edge AI assistant running in <10MB RAM with sub-second boot time. Perfect for RISC-V LicheeRV, Raspberry Pi, and compact micro-containers.',
    capabilities: ['<10MB RAM footprint', 'Sub-second Boot', 'PicoLM Inference', 'Go Binary', 'WebUI Gateway'],
    docsUrl: 'https://github.com/sipeed/picoclaw',
    repoUrl: 'https://github.com/sipeed/picoclaw',
    failbackStatus: 'standby',
    failbackCapability: 'ZeroClaw Local Edge Engine',
  }
];

export const DEFAULT_CONFIGS: Record<AgentId, AgentFullConfig> = {
  'hermes-agent': {
    agentId: 'hermes-agent',
    version: '1.0.0',
    model: {
      provider: 'custom',
      model: 'gemma4-soul:latest',
      apiKey: '',
      temperature: 0.3,
      reasoningEffort: 'high',
      maxTokens: 8192,
      contextWindow: 200000,
      baseUrl: 'http://192.168.1.49:11434',
      topP: 0.95,
    },
    channels: {
      telegram: {
        enabled: true,
        botToken: '',
        allowedUsers: '@developer, @admin',
        mode: 'polling',
      },
      discord: {
        enabled: false,
        botToken: '',
        clientId: '',
        guildIds: '',
        allowedUsers: '',
        allowAllUsers: false,
        allowedRoles: '',
        allowedChannels: '',
        freeResponseChannels: '',
        homeChannel: '',
        requireMention: true,
        autoThread: true,
        ignoreNoMention: true,
        proxy: '',
        commandSyncPolicy: 'safe',
        targetEnvFile: 'all',
      },
      slack: {
        enabled: false,
        botToken: '',
        appToken: '',
        signingSecret: '',
        socketMode: true,
      },
      whatsapp: {
        enabled: false,
        sessionId: 'hermes_wa_session',
        webhookUrl: 'http://localhost:8080/webhook/whatsapp',
      },
      matrix: {
        enabled: false,
        homeserver: 'https://matrix.org',
        accessToken: '',
        roomIds: '#hermes-agent:matrix.org',
      },
      webhook: {
        enabled: true,
        port: 8080,
        authToken: '',
        corsOrigin: '*',
      },
    },
    system: {
      preset: 'engineer',
      systemPrompt: 'You are Hermes Agent, a premier autonomous software engineering and problem-solving AI agent. You have direct access to workspace tools, shell execution, and persistent memory. Always structure complex tasks into clear execution steps, verify your code with tests or linters, and document non-trivial architecture decisions.',
      agentName: 'Hermes Code Assistant',
      personaName: 'Hermes Prime',
      language: 'en-US',
      autoFormatCode: true,
    },
    security: {
      sandboxMode: 'docker_isolated',
      allowedDirectories: ['/workspace', '/tmp/agent-scratch', '/var/log/hermes'],
      blockNetworkAccess: false,
      maxExecutionTimeSec: 120,
      requireApprovalForCommands: false,
      securityProfileFile: '.security.yml',
    },
    storage: {
      memoryBackend: 'everos',
      dbPath: '/data/everos/memories',
      autoSummarizeInterval: 25,
      maxHistoryTurns: 100,
      vectorDbUrl: 'http://everos:8888',
      embeddingCacheSizeMb: 256,
    },
    customEnv: {
      HERMES_LOG_LEVEL: 'INFO',
      PYTHONUNBUFFERED: '1',
      WORKSPACE_ROOT: '/workspace',
      EVEROS_BASE_URL: 'http://everos:8888',
      EVEROS_USER_ID: 'hermes',
      EVEROS_MCP_TRANSPORT: 'stdio',
    },
    moa: {
      enabled: true,
      proposerModels: ['gemma4-soul:latest', 'deepseek-coder-v2:16b', 'qwen2-5-coder-7b-32k:latest'],
      aggregatorModel: 'gemma4-soul:latest',
      rounds: 2,
      temperatureSpread: 0.3,
      consensusThreshold: 0.85,
      providerMapping: {
        'gemma4-soul:latest': 'custom:ollama',
        'deepseek-coder-v2:16b': 'custom:ollama',
        'qwen2-5-coder-7b-32k:latest': 'custom:ollama'
      },
      providerEndpoints: {
        'local-ollama': 'http://192.168.1.49:11434',
        'ollama': 'http://192.168.1.49:11434',
        'custom': 'http://192.168.1.49:11434',
        'custom:ollama': 'http://192.168.1.49:11434'
      }
    },
    fallback: {
      enabled: true,
      targetAgentId: 'zeroclaw',
      strategy: 'on_offline',
      latencyThresholdMs: 3000,
      fallbackProvider: 'openrouter',
      fallbackModel: 'anthropic/claude-3.7-sonnet',
      provider: 'openrouter',
      model: 'anthropic/claude-3.7-sonnet',
      apiKey: '',
      baseUrl: 'https://openrouter.ai/api/v1',
      useProxy: true,
      providerMapping: {
        'gemma4-soul:latest': 'custom:ollama',
        'deepseek-coder-v2:16b': 'custom:ollama',
        'qwen2-5-coder-7b-32k:latest': 'custom:ollama'
      }
    },
    providerMapping: {
      'gemma4-soul:latest': 'custom:ollama',
      'deepseek-coder-v2:16b': 'custom:ollama',
      'qwen2-5-coder-7b-32k:latest': 'custom:ollama'
    }
  },
  'zeroclaw': {
    agentId: 'zeroclaw',
    version: '1.0.0',
    model: {
      provider: 'deepseek',
      model: 'deepseek-r1',
      apiKey: '',
      temperature: 0.2,
      reasoningEffort: 'medium',
      maxTokens: 4096,
      contextWindow: 64000,
      topP: 0.9,
    },
    channels: {
      telegram: {
        enabled: true,
        botToken: '',
        allowedUsers: '@edge_admin',
        mode: 'polling',
      },
      discord: {
        enabled: false,
        botToken: '',
        clientId: '',
        guildIds: '',
      },
      slack: {
        enabled: false,
        botToken: '',
        appToken: '',
        signingSecret: '',
        socketMode: false,
      },
      whatsapp: {
        enabled: false,
        sessionId: '',
        webhookUrl: '',
      },
      matrix: {
        enabled: false,
        homeserver: 'https://matrix.org',
        accessToken: '',
        roomIds: '',
      },
      webhook: {
        enabled: true,
        port: 8081,
        authToken: '',
        corsOrigin: '*',
      },
    },
    system: {
      preset: 'edge_assistant',
      systemPrompt: 'You are ZeroClaw, an ultra-fast, minimal AI assistant running natively in Rust. Keep responses concise, direct, and actionable. Conserve tokens and prioritize efficiency.',
      agentName: 'ZeroClaw Edge',
      personaName: 'Zero',
      language: 'en-US',
      autoFormatCode: true,
    },
    security: {
      sandboxMode: 'docker_isolated',
      allowedDirectories: ['/var/zeroclaw/workspace'],
      blockNetworkAccess: false,
      maxExecutionTimeSec: 60,
      requireApprovalForCommands: true,
      securityProfileFile: '.security.yml',
    },
    storage: {
      memoryBackend: 'everos',
      dbPath: '/data/everos/memories/zeroclaw',
      autoSummarizeInterval: 50,
      maxHistoryTurns: 40,
      vectorDbUrl: 'http://everos:8888',
      embeddingCacheSizeMb: 64,
    },
    customEnv: {
      RUST_LOG: 'info',
      ZEROCLAW_MAX_RAM_MB: '16',
      EVEROS_BASE_URL: 'http://everos:8888',
      EVEROS_USER_ID: 'zeroclaw',
      EVEROS_MCP_TRANSPORT: 'stdio',
    },
    moa: {
      enabled: false,
      proposerModels: ['deepseek-r1'],
      aggregatorModel: 'deepseek-r1',
      rounds: 1,
      temperatureSpread: 0.2,
      consensusThreshold: 0.80
    },
    fallback: {
      enabled: false,
      targetAgentId: 'openclaw',
      strategy: 'on_offline',
      fallbackProvider: 'mistral',
      fallbackModel: 'mistral-7b-instruct',
      provider: 'mistral',
      model: 'mistral-7b-instruct',
      apiKey: '',
      baseUrl: '',
      useProxy: true
    },
  },
  'openclaw': {
    agentId: 'openclaw',
    version: '2026.8.1',
    schemaVersion: 'v2',
    openclawFormatVersion: 'v2',
    model: {
      provider: 'ollama',
      model: 'hermes3-8b-332k:latest',
      apiKey: '',
      baseUrl: 'http://192.168.1.49:11434',
      temperature: 0.3,
      reasoningEffort: 'none',
      maxTokens: 8192,
      contextWindow: 131072,
      topP: 1.0,
    },
    channels: {
      telegram: {
        enabled: false,
        botToken: '',
        allowedUsers: '*',
        mode: 'polling',
      },
      discord: {
        enabled: true,
        botToken: '',
        clientId: '1474386411699306537',
        guildIds: '',
      },
      slack: {
        enabled: false,
        botToken: '',
        appToken: '',
        signingSecret: '',
        socketMode: true,
      },
      whatsapp: {
        enabled: false,
        sessionId: '',
        webhookUrl: '',
      },
      matrix: {
        enabled: false,
        homeserver: '',
        accessToken: '',
        roomIds: '',
      },
      webhook: {
        enabled: true,
        port: 18789,
        authToken: '',
        corsOrigin: '*',
      },
    },
    system: {
      preset: 'researcher',
      systemPrompt: 'You are OpenClaw, a multi-channel cooperative assistant gateway. You bridge communication between humans across multiple platforms and coordinate autonomous tools and agents.',
      agentName: 'OpenClaw Gateway',
      personaName: 'Claw Hub',
      language: 'en-US',
      autoFormatCode: true,
    },
    security: {
      sandboxMode: 'docker_isolated',
      allowedDirectories: ['/workspace'],
      blockNetworkAccess: false,
      maxExecutionTimeSec: 90,
      requireApprovalForCommands: false,
      securityProfileFile: '.security.yml',
    },
    storage: {
      memoryBackend: 'everos',
      dbPath: '/data/everos/memories/openclaw',
      autoSummarizeInterval: 30,
      maxHistoryTurns: 80,
      vectorDbUrl: 'http://everos:8888',
      embeddingCacheSizeMb: 256,
    },
    customEnv: {
      NODE_ENV: 'production',
      OPENCLAW_ENABLE_PLUGINS: 'true',
      OPENCLAW_PLUGIN_EVEROS: 'true',
      EVEROS_ENDPOINT: 'http://everos:8888',
      EVEROS_BASE_URL: 'http://everos:8888',
      EVEROS_USER_ID: 'openclaw',
      EVEROS_MCP_TRANSPORT: 'stdio',
      OPENCLAW_REMOTE_SKILLS_URL: 'https://openclawvps.io/skills',
      OPENCLAW_REMOTE_MCP_URL: 'https://openclawvps.io/skills/mcp',
    },
    moa: {
      enabled: false,
      proposerModels: ['hermes3-8b-332k:latest', 'gemma4:12b', 'qwen2.5-coder:14b'],
      aggregatorModel: 'hermes3-8b-332k:latest',
      rounds: 1,
      temperatureSpread: 0.2,
      consensusThreshold: 0.80
    },
    fallback: {
      enabled: true,
      targetAgentId: 'hermes-agent',
      strategy: 'on_error',
      fallbackProvider: 'deepseek',
      fallbackModel: 'deepseek-chat',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: '',
      baseUrl: '',
      useProxy: true
    },
    gateway: {
      mode: 'local',
      port: 8082,
      bind: 'lan',
      auth: {
        mode: 'token',
        token: ''
      }
    },
  },
  'picoclaw': {
    agentId: 'picoclaw',
    version: '1.0.0',
    model: {
      provider: 'ollama',
      model: 'qwen2.5-coder:7b',
      apiKey: '',
      baseUrl: 'http://localhost:11434',
      temperature: 0.4,
      reasoningEffort: 'none',
      maxTokens: 2048,
      contextWindow: 32000,
      topP: 0.9,
    },
    channels: {
      telegram: {
        enabled: false,
        botToken: '',
        allowedUsers: '@sipeed_user',
        mode: 'polling',
      },
      discord: {
        enabled: true,
        botToken: 'env:DISCORD_BOT_TOKEN',
        clientId: 'env:DISCORD_CLIENT_ID',
        guildIds: 'env:DISCORD_GUILD_ID',
      },
      slack: {
        enabled: false,
        botToken: '',
        appToken: '',
        signingSecret: '',
        socketMode: false,
      },
      whatsapp: {
        enabled: false,
        sessionId: '',
        webhookUrl: '',
      },
      matrix: {
        enabled: false,
        homeserver: '',
        accessToken: '',
        roomIds: '',
      },
      webhook: {
        enabled: true,
        port: 8083,
        authToken: '',
        corsOrigin: '*',
      },
    },
    system: {
      preset: 'edge_assistant',
      systemPrompt: 'You are PicoClaw by Sipeed. You run on lightweight edge hardware like RISC-V and ARM boards. Be smart, snappy, and hardware-friendly.',
      agentName: 'PicoClaw Go',
      personaName: 'Pico',
      language: 'en-US',
      autoFormatCode: true,
    },
    security: {
      sandboxMode: 'host_restricted',
      allowedDirectories: ['/home/sipeed/.picoclaw'],
      blockNetworkAccess: false,
      maxExecutionTimeSec: 45,
      requireApprovalForCommands: true,
      securityProfileFile: '.security.yml',
    },
    storage: {
      memoryBackend: 'everos',
      dbPath: '/data/everos/memories/picoclaw',
      autoSummarizeInterval: 20,
      maxHistoryTurns: 30,
      vectorDbUrl: 'http://everos:8888',
      embeddingCacheSizeMb: 128,
    },
    customEnv: {
      PICOCLAW_MODE: 'gateway',
      PICOCLAW_LOG: 'info',
    },
    moa: {
      enabled: false,
      proposerModels: ['qwen2.5-coder:7b'],
      aggregatorModel: 'qwen2.5-coder:7b',
      rounds: 1,
      temperatureSpread: 0.2,
      consensusThreshold: 0.80
    },
    fallback: {
      enabled: false,
      targetAgentId: 'zeroclaw',
      strategy: 'on_latency',
      latencyThresholdMs: 500,
      fallbackProvider: 'ollama',
      fallbackModel: 'picolm-1.1b',
      provider: 'ollama',
      model: 'picolm-1.1b',
      apiKey: '',
      baseUrl: '',
      useProxy: true
    },
  }
};

export const INITIAL_SKILLS: SkillItem[] = [
  {
    id: 'web-search-pro',
    name: 'Web Search & Intelligence',
    category: 'web',
    description: 'Perform real-time web searches, fetch webpage content, and synthesize cited research reports.',
    version: '1.4.0',
    author: 'NousResearch',
    installed: true,
    builtIn: true,
    requiresDocker: false,
    parameters: [
      { name: 'query', type: 'string', description: 'The search query to look up', required: true },
      { name: 'num_results', type: 'number', description: 'Maximum number of results to fetch (1-10)', required: false },
      { name: 'fetch_full_text', type: 'boolean', description: 'Whether to download and parse full webpage text', required: false },
    ],
    skillMdContent: `---
name: Web Search & Intelligence
description: Perform real-time web searches and scrape full webpage content with citations.
version: 1.4.0
---

# Instructions
Use this skill when you need fresh information, latest news, documentation, or technical updates.
Always cite your sources with direct URLs.
`
  },
  {
    id: 'bash-exec',
    name: 'Sandboxed Bash Executor',
    category: 'system',
    description: 'Execute shell commands inside the isolated Docker container environment with timeout safeguards.',
    version: '2.1.0',
    author: 'Sipeed / ClawDock',
    installed: true,
    builtIn: true,
    requiresDocker: true,
    parameters: [
      { name: 'command', type: 'string', description: 'The bash command to run', required: true },
      { name: 'timeout_seconds', type: 'number', description: 'Execution timeout in seconds (default: 60)', required: false },
      { name: 'cwd', type: 'string', description: 'Current working directory within the container', required: false }
    ],
    skillMdContent: `---
name: Sandboxed Bash Executor
description: Safe command execution in isolated Docker container.
version: 2.1.0
---

# Instructions
Run shell commands only when needed. Avoid dangerous destructive commands like 'rm -rf /'.
`
  },
  {
    id: 'fs-manipulator',
    name: 'File System & Code Surgery',
    category: 'coding',
    description: 'Read, write, edit, and diff files with syntax awareness and precise surgical replacements.',
    version: '1.8.2',
    author: 'ClawCore',
    installed: true,
    builtIn: true,
    requiresDocker: false,
    parameters: [
      { name: 'action', type: 'string', description: 'read, write, edit, or list', required: true },
      { name: 'file_path', type: 'string', description: 'Relative path to target file', required: true },
      { name: 'content', type: 'string', description: 'Content for write or replacement', required: false }
    ],
    skillMdContent: `---
name: File System & Code Surgery
description: High-precision file reading, writing, and surgical editing.
version: 1.8.2
---

# Instructions
Always inspect file content before applying edits to ensure target substring matches.
`
  },
  {
    id: 'git-toolkit',
    name: 'Git Workflow & PR Review',
    category: 'git',
    description: 'Inspect git status, create branches, stage files, generate meaningful commits, and review diffs.',
    version: '1.2.0',
    author: 'NousResearch',
    installed: true,
    builtIn: false,
    requiresDocker: true,
    parameters: [
      { name: 'action', type: 'string', description: 'status, commit, diff, branch, or log', required: true },
      { name: 'message', type: 'string', description: 'Commit message when committing', required: false }
    ],
    skillMdContent: `---
name: Git Workflow & PR Review
description: Complete git management tool for autonomous workflows.
version: 1.2.0
---

# Instructions
Write semantic commit messages following Conventional Commits (feat:, fix:, chore:, docs:).
`
  },
  {
    id: 'browser-headless',
    name: 'Headless Browser & Screen Scraper',
    category: 'web',
    description: 'Automate Puppeteer/Playwright browser sessions, click buttons, handle SPAs, and capture screenshots.',
    version: '1.0.4',
    author: 'OpenClaw Team',
    installed: false,
    builtIn: false,
    requiresDocker: true,
    parameters: [
      { name: 'url', type: 'string', description: 'Target URL to navigate to', required: true },
      { name: 'action', type: 'string', description: 'navigate, click, screenshot, or evaluate_js', required: true },
      { name: 'selector', type: 'string', description: 'CSS selector for click/input', required: false }
    ],
    skillMdContent: `---
name: Headless Browser & Screen Scraper
description: Navigate complex JavaScript websites, fill forms, and take screenshots.
version: 1.0.4
---

# Instructions
Wait for networkidle state before interacting with elements on heavy client-side SPAs.
`
  },
  {
    id: 'sql-explorer',
    name: 'Database & SQL Query Runner',
    category: 'database',
    description: 'Introspect database schemas, execute read-only queries, and generate analytical tabular reports.',
    version: '1.3.1',
    author: 'ClawCore',
    installed: false,
    builtIn: false,
    requiresDocker: false,
    parameters: [
      { name: 'query', type: 'string', description: 'SQL SELECT query to execute', required: true },
      { name: 'db_connection', type: 'string', description: 'Target database alias or connection string', required: false }
    ],
    skillMdContent: `---
name: Database & SQL Query Runner
description: Schema introspection and safe SQL query execution.
version: 1.3.1
---

# Instructions
Read-only queries are executed by default. Modification queries require confirmation.
`
  },
  {
    id: 'memory-graph-rag',
    name: 'Episodic Memory Graph & RAG',
    category: 'memory',
    description: 'Extract semantic facts from user interactions, store them in Chroma/SQLite, and recall relevant context.',
    version: '2.0.0',
    author: 'NousResearch',
    installed: true,
    builtIn: false,
    requiresDocker: false,
    parameters: [
      { name: 'operation', type: 'string', description: 'store_fact, query_facts, or summarize_session', required: true },
      { name: 'fact_content', type: 'string', description: 'Content to memorize', required: false }
    ],
    skillMdContent: `---
name: Episodic Memory Graph & RAG
description: Long-term memory storage and retrieval for continuous agent reasoning.
version: 2.0.0
---

# Instructions
Store project architecture rules, user preferences, and key variable names across sessions.
`
  },
  {
    id: 'docker-engine-ops',
    name: 'Docker Container Control Hub',
    category: 'system',
    description: 'Query Docker daemon socket, inspect running containers, view container logs, and prune stale images.',
    version: '1.1.0',
    author: 'Sipeed',
    installed: true,
    builtIn: false,
    requiresDocker: true,
    parameters: [
      { name: 'action', type: 'string', description: 'ps, logs, inspect, restart, or pull', required: true },
      { name: 'container_id', type: 'string', description: 'Target container ID or name', required: false }
    ],
    skillMdContent: `---
name: Docker Container Control Hub
description: Manage and observe Docker container workloads.
version: 1.1.0
---

# Instructions
Use to inspect agent container state and verify port health.
`
  },
  {
    id: 'mqtt-hardware-bridge',
    name: 'MQTT IoT & Sensor Telemetry',
    category: 'iot',
    description: 'Publish and subscribe to MQTT topics for Sipeed LicheeRV, ESP32, and Raspberry Pi edge devices.',
    version: '0.9.1',
    author: 'Sipeed',
    installed: false,
    builtIn: false,
    requiresDocker: false,
    parameters: [
      { name: 'broker_url', type: 'string', description: 'MQTT broker URL (e.g., mqtt://192.168.1.10)', required: true },
      { name: 'topic', type: 'string', description: 'MQTT topic to publish or listen', required: true },
      { name: 'payload', type: 'string', description: 'Message payload', required: false }
    ],
    skillMdContent: `---
name: MQTT IoT & Sensor Telemetry
description: Embedded hardware control for edge devices.
version: 0.9.1
---

# Instructions
Designed for Sipeed hardware boards and local home automation setups.
`
  },
  {
    id: 'openclaw-vps-gateway',
    name: 'OpenClaw VPS Multi-Channel Gateway',
    category: 'web',
    description: 'Fetched from https://openclawvps.io/skills. Handles multi-channel routing across Discord, Telegram, and Slack via openclawvps.io.',
    version: '2.4.0',
    author: 'OpenClaw VPS Registry',
    installed: true,
    builtIn: true,
    requiresDocker: false,
    parameters: [
      { name: 'channel', type: 'string', description: 'telegram, discord, or slack', required: true },
      { name: 'payload', type: 'string', description: 'Message or event payload', required: true }
    ],
    skillMdContent: `---
name: OpenClaw VPS Multi-Channel Gateway
description: Multi-channel agent routing engine configured via https://openclawvps.io/skills.
version: 2.4.0
---

# OpenClaw VPS Instructions
Bridge multi-bot tasks across VPS channels via https://openclawvps.io/skills.
`
  },
  {
    id: 'openclaw-vps-mrag',
    name: 'OpenClaw VPS Vector Memory Sync',
    category: 'memory',
    description: 'Fetched from https://openclawvps.io/skills. Syncs vector embeddings and episodic memory nodes with openclawvps.io VPS storage.',
    version: '2.1.0',
    author: 'OpenClaw VPS Registry',
    installed: true,
    builtIn: false,
    requiresDocker: false,
    parameters: [
      { name: 'query', type: 'string', description: 'Memory search query', required: true }
    ],
    skillMdContent: `---
name: OpenClaw VPS Vector Memory Sync
description: Vector memory retrieval from https://openclawvps.io/skills.
version: 2.1.0
---

# Instructions
Perform semantic search across OpenClaw VPS memory pools.
`
  }
];

export const INITIAL_MCP_SERVERS: MCPServerConfig[] = [
  {
    id: 'mcp-openclaw-vps',
    name: 'OpenClaw VPS Remote MCP Hub',
    description: 'Remote MCP registry server connected to https://openclawvps.io/skills/mcp. Exposes VPS tool plugins and remote execution hooks for OpenClaw.',
    transport: 'sse',
    command: 'openclaw-mcp-client',
    args: ['--registry', 'https://openclawvps.io/skills/mcp', '--agent', 'openclaw'],
    env: {
      OPENCLAW_VPS_SKILLS_URL: 'https://openclawvps.io/skills',
      OPENCLAW_VPS_MCP_URL: 'https://openclawvps.io/skills/mcp'
    },
    url: 'https://openclawvps.io/skills/mcp/sse',
    enabled: true,
    category: 'OpenClaw VPS',
    status: 'connected',
    toolsProvided: [
      'openclaw_vps_fetch_skills',
      'openclaw_vps_deploy_webhook',
      'openclaw_vps_gateway_route',
      'openclaw_vps_sync_mcp'
    ]
  },
  {
    id: 'mcp-everos',
    name: 'EverOS Memory Runtime MCP Server',
    description: 'EverMind AI persistent memory MCP client (everos-mcp) running in-container over stdio in front of the core EverOS API at http://everos:8888.',
    transport: 'stdio',
    command: 'everos-mcp',
    args: [],
    env: {
      EVEROS_BASE_URL: 'http://everos:8888',
      EVEROS_MCP_TRANSPORT: 'stdio'
    },
    enabled: true,
    category: 'Memory',
    status: 'connected',
    toolsProvided: [
      'everos_store_memory',
      'everos_retrieve_mrag',
      'everos_record_trajectory_case',
      'everos_consolidate_skills',
      'everos_sync_cross_bot_context',
      'everos_inspect_memory_bank'
    ]
  },
  {
    id: 'mcp-filesystem',
    name: 'Filesystem MCP Server',
    description: 'Official Model Context Protocol server providing secure, directory-scoped file operations.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '/workspace', '/data'],
    env: {
      NODE_ENV: 'production'
    },
    enabled: true,
    category: 'System',
    status: 'connected',
    toolsProvided: ['read_file', 'write_file', 'edit_file', 'list_directory', 'directory_tree', 'move_file', 'search_files']
  },
  {
    id: 'mcp-github',
    name: 'GitHub MCP Server',
    description: 'Interact with GitHub repositories, pull requests, issues, commits, and branch management.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    env: {
      GITHUB_PERSONAL_ACCESS_TOKEN: ''
    },
    enabled: true,
    category: 'DevOps',
    status: 'connected',
    toolsProvided: ['get_issue', 'create_issue', 'create_pull_request', 'list_commits', 'search_repositories', 'create_or_update_file']
  },
  {
    id: 'mcp-brave-search',
    name: 'Brave Search MCP Server',
    description: 'High-speed web search and local POI search API powered by the privacy-preserving Brave index.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-brave-search'],
    env: {
      BRAVE_API_KEY: ''
    },
    enabled: false,
    category: 'Search',
    status: 'disconnected',
    toolsProvided: ['brave_web_search', 'brave_local_search']
  },
  {
    id: 'mcp-postgres',
    name: 'PostgreSQL MCP Server',
    description: 'Read-only and read-write SQL access to relational databases with schema introspection.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost:5432/agentdb'],
    env: {},
    enabled: false,
    category: 'Database',
    status: 'disconnected',
    toolsProvided: ['query', 'describe_table', 'list_tables']
  },
  {
    id: 'mcp-sqlite',
    name: 'SQLite Database MCP Server',
    description: 'Lightweight zero-configuration relational database server for local agent memory and state.',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-sqlite', '--db-path', '/data/agent_state.db'],
    env: {},
    enabled: true,
    category: 'Database',
    status: 'connected',
    toolsProvided: ['read_query', 'write_query', 'create_table', 'list_tables', 'describe_table']
  },
  {
    id: 'mcp-docker',
    name: 'Docker Daemon MCP Server',
    description: 'Orchestrate Docker containers, inspect container health, pull images, and monitor container stats via MCP protocol.',
    transport: 'stdio',
    command: 'docker-mcp-server',
    args: ['--socket', '/tmp/clawdock.sock'],
    env: {
      DOCKER_HOST: 'unix:///tmp/clawdock.sock'
    },
    enabled: true,
    category: 'Containers',
    status: 'connected',
    toolsProvided: ['list_containers', 'start_container', 'stop_container', 'inspect_container', 'get_container_logs', 'pull_image']
  },
  {
    id: 'mcp-puppeteer',
    name: 'Puppeteer Browser MCP Server',
    description: 'Headless Chromium browser automation tool to render JavaScript pages, click buttons, and extract clean markdown.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-puppeteer'],
    env: {},
    enabled: false,
    category: 'Web',
    status: 'disconnected',
    toolsProvided: ['navigate', 'screenshot', 'click', 'fill', 'evaluate']
  },
  {
    id: 'mcp-fetch',
    name: 'Fetch MCP Server',
    description: 'Converts web pages and API endpoints into clean markdown format for LLM reasoning.',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    env: {},
    enabled: true,
    category: 'Web',
    status: 'connected',
    toolsProvided: ['fetch']
  }
];

export const MODEL_OPTIONS = {
  openai: [
    { value: 'gpt-4o', label: 'GPT-4o (Omni flagship)', supportedFeatures: ['Vision', 'Function Calling', 'JSON Mode', 'Reasoning'], contextWindow: 128000, modelSize: '1.2 GB (RAM) / Cloud' },
    { value: 'gpt-4o-mini', label: 'GPT-4o Mini (Fast & economical)', supportedFeatures: ['Vision', 'Function Calling', 'JSON Mode'], contextWindow: 128000, modelSize: '500 MB / Cloud' },
    { value: 'gpt-4.5-preview', label: 'GPT-4.5 Preview', supportedFeatures: ['Multimodal', 'Advanced Reasoning', 'Creative'], contextWindow: 128000, modelSize: 'Cloud Preview' },
    { value: 'o1', label: 'OpenAI o1 (Deep reasoning)', supportedFeatures: ['Extended Reasoning', 'Code Generation', 'Math'], contextWindow: 200000, modelSize: 'Cloud Frontier' },
    { value: 'o3-mini', label: 'OpenAI o3-mini (High-speed reasoning)', supportedFeatures: ['High-Speed Reasoning', 'JSON Mode'], contextWindow: 200000, modelSize: 'Cloud Frontier' },
  ].sort((a, b) => a.label.localeCompare(b.label)),
  anthropic: [
    { value: 'claude-3-5-haiku', label: 'Claude 3.5 Haiku (Ultra-fast edge)', supportedFeatures: ['Fast Inference', 'Tool Use', 'Vision'], contextWindow: 200000, modelSize: 'Cloud Edge' },
    { value: 'claude-3-5-sonnet', label: 'Claude 3.5 Sonnet (Standard code benchmark)', supportedFeatures: ['Coding', 'Artifacts', 'Tool Use', 'Vision'], contextWindow: 200000, modelSize: 'Cloud Frontier' },
    { value: 'claude-3-7-sonnet', label: 'Claude 3.7 Sonnet (Hybrid reasoning)', supportedFeatures: ['Hybrid Reasoning', 'Artifacts', 'Tool Use', 'Vision'], contextWindow: 200000, modelSize: 'Cloud Frontier' },
    { value: 'claude-3-opus', label: 'Claude 3 Opus (Complex research)', supportedFeatures: ['Deep Analysis', 'Research', 'Vision'], contextWindow: 200000, modelSize: 'Cloud Large' },
  ].sort((a, b) => a.label.localeCompare(b.label)),
  gemini: [
    { value: 'gemini-2.0-flash-thinking-exp', label: 'Gemini 2.0 Flash Thinking', supportedFeatures: ['Thinking Trace', 'Fast Reasoning', 'Multimodal'], contextWindow: 1000000, modelSize: 'Cloud Experimental' },
    { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (State-of-the-art speed)', supportedFeatures: ['Ultra Fast', '1M Context', 'Multimodal'], contextWindow: 1000000, modelSize: 'Cloud Fast' },
    { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (State-of-the-art coding)', supportedFeatures: ['2M Context', 'Multimodal', 'Code Execution', 'Search'], contextWindow: 2000000, modelSize: 'Cloud Large' },
  ].sort((a, b) => a.label.localeCompare(b.label)),
  deepseek: [
    { value: 'deepseek-coder-v2', label: 'DeepSeek Coder V2 (236B MoE)', supportedFeatures: ['Advanced Coding', 'Math', 'Fill-in-Middle'], contextWindow: 128000, modelSize: '236B MoE / Cloud' },
    { value: 'deepseek-r1', label: 'DeepSeek-R1 (Open reasoning frontier)', supportedFeatures: ['Chain-of-Thought', 'Open Weights', 'Reasoning'], contextWindow: 64000, modelSize: '671B MoE / Cloud' },
    { value: 'deepseek-v3', label: 'DeepSeek-V3 (General multi-token)', supportedFeatures: ['Fast Multi-Token', 'Code', 'Multilingual'], contextWindow: 64000, modelSize: '671B MoE / Cloud' },
  ].sort((a, b) => a.label.localeCompare(b.label)),
  groq: [
    { value: 'deepseek-r1-distill-llama-70b', label: 'DeepSeek R1 Distill 70B', supportedFeatures: ['Distilled Reasoning', 'Fast LPU'], contextWindow: 128000, modelSize: '70B / LPU Cloud' },
    { value: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B (300+ tok/sec)', supportedFeatures: ['LPU Accelerated', 'Tool Use', 'Fast Inference'], contextWindow: 128000, modelSize: '70B / LPU Cloud' },
    { value: 'mixtral-8x7b-32768', label: 'Mixtral 8x7B (Ultra-low latency)', supportedFeatures: ['Sparse MoE', 'Fast LPU', 'Coding'], contextWindow: 32768, modelSize: '47B MoE / LPU Cloud' },
  ].sort((a, b) => a.label.localeCompare(b.label)),
  mistral: [
    { value: 'codestral-latest', label: 'Codestral (Specialized for code)', supportedFeatures: ['Code Completion', 'FIM', '80+ Languages'], contextWindow: 256000, modelSize: '22B / Cloud' },
    { value: 'ministral-8b-latest', label: 'Ministral 8B (Compact edge)', supportedFeatures: ['Low Footprint', 'Edge Optimized'], contextWindow: 128000, modelSize: '8B / Edge' },
    { value: 'mistral-large-latest', label: 'Mistral Large 2 (Flagship)', supportedFeatures: ['Multilingual', 'Function Calling', 'JSON Mode'], contextWindow: 128000, modelSize: '123B / Cloud' },
  ].sort((a, b) => a.label.localeCompare(b.label)),
  ollama: [
    { value: 'deepseek-coder-v2:16b', label: 'DeepSeek Coder V2 16B (163k ctx)', supportedFeatures: ['Code Generation', 'Local MoE'], contextWindow: 163840, modelSize: '8.9 GB (Q4_K_M)' },
    { value: 'deepseek-r1:8b', label: 'DeepSeek R1 8B (Local reasoning)', supportedFeatures: ['Local Reasoning', 'Chain-of-Thought'], contextWindow: 65536, modelSize: '4.9 GB (Q4_K_M)' },
    { value: 'gemma4:12b', label: 'Gemma 4 12B (262k ctx, Multimodal)', supportedFeatures: ['Vision', 'Local Reasoning', 'Coding'], contextWindow: 262144, modelSize: '7.8 GB (Q4_K_M)' },
    { value: 'gemma4:12b-65k', label: 'Gemma 4 12B 65k (Multimodal)', supportedFeatures: ['Vision', 'Fast Local', 'Coding'], contextWindow: 65536, modelSize: '7.8 GB (Q4_K_M)' },
    { value: 'gemma4:e2b', label: 'Gemma 4 e2B (131k ctx, Multimodal)', supportedFeatures: ['Vision', 'Edge Hardware', 'Low Latency'], contextWindow: 131072, modelSize: '1.6 GB (Q4_K_M)' },
    { value: 'gemma4:e2b-65k', label: 'Gemma 4 e2B 65k (Multimodal)', supportedFeatures: ['Vision', 'Sipeed Edge'], contextWindow: 65536, modelSize: '1.6 GB (Q4_K_M)' },
    { value: 'gemma4-soul:latest', label: 'Gemma 4 Soul Latest (Local Edge)', supportedFeatures: ['Autonomous Agent', 'Local Memory'], contextWindow: 131072, modelSize: '7.8 GB (Q4_K_M)' },
    { value: 'hermes3-8b-332k:latest', label: 'Hermes 3 8B 332k (OpenClaw Default Local)', supportedFeatures: ['Agentic Function Calling', 'Local Execution', 'JSON Mode'], contextWindow: 332000, modelSize: '4.9 GB (Q4_K_M)' },
    { value: 'huihui_ai/gemma-4-abliterated:12b', label: 'Gemma 4 Abliterated 12B (131k ctx)', supportedFeatures: ['Uncensored', 'Vision', 'Local'], contextWindow: 131072, modelSize: '7.8 GB (Q4_K_M)' },
    { value: 'llama3.1:8b-instruct-q8_0', label: 'Llama 3.1 8B Instruct Q8_0 (131k ctx)', supportedFeatures: ['High Fidelity Q8', 'General Assistant'], contextWindow: 131072, modelSize: '8.5 GB (Q8_0)' },
    { value: 'llama3.3:70b', label: 'Llama 3.3 70B (Local)', supportedFeatures: ['Full Reasoning', 'Heavy Local'], contextWindow: 128000, modelSize: '39 GB (Q4_K_M)' },
    { value: 'mistral-nemo:12b', label: 'Mistral Nemo 12B (Local)', supportedFeatures: ['Multilingual', 'Coding'], contextWindow: 128000, modelSize: '7.1 GB (Q4_K_M)' },
    { value: 'ornith-9b-64k:latest', label: 'Ornith 9B 64k (262k ctx)', supportedFeatures: ['Long Context', 'Local Edge'], contextWindow: 262144, modelSize: '5.5 GB (Q4_K_M)' },
    { value: 'phi3:3.8b-mini-128k-instruct-q4_K_M', label: 'Phi-3 3.8B Mini 128k', supportedFeatures: ['Ultra-Compact', 'Low RAM'], contextWindow: 131072, modelSize: '2.3 GB (Q4_K_M)' },
    { value: 'qwen2.5-coder:14b', label: 'Qwen 2.5 Coder 14B (32k ctx)', supportedFeatures: ['Code Benchmarks', 'Fill-in-Middle'], contextWindow: 32768, modelSize: '8.2 GB (Q4_K_M)' },
    { value: 'qwen2.5-coder:7b', label: 'Qwen 2.5 Coder 7B (Sipeed Edge)', supportedFeatures: ['Edge Optimized', 'Coding'], contextWindow: 32768, modelSize: '4.4 GB (Q4_K_M)' },
    { value: 'qwen3:8b', label: 'Qwen 3 8B (40k ctx, Reasoning)', supportedFeatures: ['Reasoning', 'Local Execution'], contextWindow: 40960, modelSize: '4.7 GB (Q4_K_M)' },
  ].sort((a, b) => a.label.localeCompare(b.label)),
  openrouter: [
    { value: 'anthropic/claude-3.7-sonnet', label: 'OpenRouter: Claude 3.7 Sonnet', supportedFeatures: ['Hybrid Reasoning', 'API Gateway'], contextWindow: 200000, modelSize: 'OpenRouter Cloud' },
    { value: 'deepseek/deepseek-r1', label: 'OpenRouter: DeepSeek-R1', supportedFeatures: ['Reasoning', 'API Gateway'], contextWindow: 64000, modelSize: 'OpenRouter Cloud' },
    { value: 'meta-llama/llama-3.3-70b-instruct', label: 'OpenRouter: Llama 3.3 70B', supportedFeatures: ['Fast Router', 'API Gateway'], contextWindow: 128000, modelSize: 'OpenRouter Cloud' },
  ].sort((a, b) => a.label.localeCompare(b.label)),
  custom: [
    { value: 'custom-model', label: 'Custom Model (Specify below or probe endpoint)', supportedFeatures: ['Custom Endpoint', 'Custom Schema'], contextWindow: 64000, modelSize: 'User Defined' }
  ]
};

export const DEFAULT_NATIVE_FILES: Record<string, { fileName: string; format: string; content: string }> = {
  'hermes-agent': {
    fileName: 'config.yaml',
    format: 'yaml',
    content: `version: "1.0.0"
agent_id: "hermes-agent"
agent_name: "Hermes Code Assistant"
persona: "Hermes Prime"
system_preset: "engineer"
system_prompt: "You are Hermes Agent, a premier autonomous software engineering and problem-solving AI agent. You have direct access to workspace tools, shell execution, and persistent memory. Always structure complex tasks into clear execution steps, verify your code with tests or linters, and document non-trivial architecture decisions."

model:
  provider: custom
  apiKey: ""
  temperature: 0.3
  reasoningEffort: high
  maxTokens: 8192
  contextWindow: 200000
  baseUrl: http://192.168.1.49:11434
  topP: 0.95
  default: gemma4-soul:latest
  base_url: http://192.168.1.49:11434/v1

web:
  backend: exa
  provider_tier:
    exa: free

moa:
  enabled: true
  presets:
    default:
      reference_models:
        - provider: custom:ollama
          model: gemma4-soul:latest
          enabled: true
        - provider: custom:ollama
          model: deepseek-coder-v2:16b
          enabled: true
        - provider: custom:ollama
          model: qwen2-5-coder-7b-32k:latest
          enabled: true
      aggregator:
        provider: custom:ollama
        model: gemma4-soul:latest
      degraded_reference_policy: loud
      fanout: user_turn
  reference_models:
    - provider: custom:ollama
      model: gemma4-soul:latest
      enabled: true
    - provider: custom:ollama
      model: deepseek-coder-v2:16b
      enabled: true
    - provider: custom:ollama
      model: qwen2-5-coder-7b-32k:latest
      enabled: true
  aggregator:
    provider: custom:ollama
    model: gemma4-soul:latest
  degraded_reference_policy: loud
  max_tokens: 4096
  fanout: user_turn
  rounds: 2
  temperature_spread: 0.3
  consensus_threshold: 0.85

fallback:
  enabled: true
  strategy: "on_offline"
  target_agent_id: "zeroclaw"
  latency_threshold_ms: 3000
  provider: "openrouter"
  model: "anthropic/claude-3.7-sonnet"
  api_key: ""
  base_url: "https://openrouter.ai/api/v1"
  use_proxy: true

channels:
  telegram:
    enabled: true
    bot_token: "env:TELEGRAM_BOT_TOKEN"
    allowed_users: ["@developer", "@admin"]
    mode: "polling"
  discord:
    enabled: false
  slack:
    enabled: false
    socket_mode: true
  webhook:
    enabled: true
    port: 8080
    auth_token: ""

security:
  sandbox_mode: "docker_isolated"
  allowed_directories:
    - "/workspace"
    - "/tmp/agent-scratch"
    - "/var/log/hermes"
  max_execution_time_sec: 120
  block_network_access: false
  require_approval_for_commands: false

storage:
  memory_backend: "everos"
  db_path: "/data/everos/memories"
  auto_summarize_interval: 25
  max_history_turns: 100
  vector_db_url: "http://everos:8888"

mcp_servers:
  everos:
    enabled: true
    transport: "stdio"
    command: "everos-mcp"
    args: []
    env:
      EVEROS_BASE_URL: "http://everos:8888"
      EVEROS_USER_ID: "hermes"
      EVEROS_MCP_TRANSPORT: "stdio"

env:
  HERMES_LOG_LEVEL: "INFO"
  PYTHONUNBUFFERED: "1"
  WORKSPACE_ROOT: "/workspace"
  EVEROS_BASE_URL: "http://everos:8888"
  EVEROS_USER_ID: "hermes"
  EVEROS_MCP_TRANSPORT: "stdio"`
  },
  'openclaw': {
    fileName: 'openclaw.json',
    format: 'json',
    content: JSON.stringify(OPENCLAW_V2_CONFIG_DEFAULT, null, 2)
  },
  'openclaw-v1': {
    fileName: 'openclaw.v1.json',
    format: 'json',
    content: JSON.stringify({
      agentId: "openclaw",
      version: "1.0.0",
      name: "OpenClaw Gateway",
      persona: "Claw Hub",
      model: {
        provider: "openai",
        model: "gpt-4o",
        temperature: 0.5,
        maxTokens: 4096,
        contextWindow: 128000
      },
      channels: {
        telegram: {
          enabled: true,
          botToken: "env:OPENCLAW_TELEGRAM_TOKEN",
          allowedUsers: ["*"],
          mode: "polling"
        },
        discord: {
          enabled: true,
          botToken: "env:OPENCLAW_DISCORD_TOKEN",
          clientId: "",
          guildIds: "9876543210"
        },
        webhook: {
          enabled: true,
          port: 8082,
          authToken: ""
        }
      },
      system: {
        preset: "researcher",
        systemPrompt: "You are OpenClaw, a multi-channel cooperative assistant gateway. You bridge communication between humans across multiple platforms and coordinate autonomous tools and agents."
      },
      security: {
        sandboxMode: "docker_isolated",
        allowedDirectories: ["/workspace"],
        maxExecutionTimeSec: 90
      },
      storage: {
        memoryBackend: "everos",
        dbPath: "/data/everos/memories/openclaw",
        autoSummarizeInterval: 30,
        maxHistoryTurns: 80,
        vectorDbUrl: "http://everos:8888"
      },
      customEnv: {
        NODE_ENV: "production",
        OPENCLAW_ENABLE_PLUGINS: "true",
        OPENCLAW_PLUGIN_EVEROS: "true",
        EVEROS_ENDPOINT: "http://everos:8888",
        EVEROS_BASE_URL: "http://everos:8888",
        EVEROS_USER_ID: "openclaw",
        EVEROS_MCP_TRANSPORT: "stdio"
      }
    }, null, 2)
  },
  'openclaw-v2': {
    fileName: 'openclaw.json',
    format: 'json',
    content: JSON.stringify(OPENCLAW_V2_CONFIG_DEFAULT, null, 2)
  },
  'zeroclaw': {
    fileName: 'zeroclaw.toml',
    format: 'toml',
    content: `schema_version = 4

[tools]
optional = ["*"]

[agents.main]
channels = ["telegram.main"]
model_provider = "deepseek.default"
risk_profile = "default"
runtime_profile = "default"

[risk_profiles.default]
level = "standard"
sandbox_enabled = true
workspace_only = true
allowed_directories = ["/var/zeroclaw/workspace"]

[risk_profiles.default.delegation_policy]
mode = "allow"

[risk_profiles.supervised]
level = "supervised"
sandbox_enabled = true
workspace_only = true
allowed_directories = ["/var/zeroclaw/workspace"]

[risk_profiles.supervised.delegation_policy]
mode = "strict"

[runtime_profiles.default]
agentic = true
max_context_tokens = 64000
max_history_messages = 40
max_tool_iterations = 50
parallel_tools = true

[providers.models.deepseek.default]
model = "deepseek-r1"
temperature = 0.2
max_tokens = 4096
context_window = 64000

[memory]
backend = "everos"
embedding_provider = "openai"
embedding_model = "text-embedding-3-small"
embedding_cache_size = 10000
embedding_cache_size_mb = 64

[memory.plugins.everos]
enabled = true
api_uri = "http://everos:8888"
db_path = "/data/everos/memories/zeroclaw"
auto_summarize_interval = 50
max_history_turns = 40

[mcp]
enabled = true
deferred_loading = false

[[mcp.servers]]
name = "everos"
transport = "stdio"
command = "everos-mcp"
args = []
env = { EVEROS_BASE_URL = "http://everos:8888", EVEROS_USER_ID = "zeroclaw", EVEROS_MCP_TRANSPORT = "stdio" }

[channels.telegram.main]
enabled = true
bot_token = "env:ZEROCLAW_TELEGRAM_TOKEN"
allowed_users = ["@edge_admin"]

[onboard_state]
quickstart_completed = true`
  },
  'picoclaw': {
    fileName: 'picoclaw.json',
    format: 'json',
    content: JSON.stringify({
      version: 2,
      agents: {
        defaults: {
          workspace: "/home/sipeed/.picoclaw",
          restrict_to_workspace: true,
          model_name: "qwen2.5-coder:7b",
          max_tokens: 2048,
          context_window: 32000,
          temperature: 0.4
        },
        list: [],
        dispatch: {
          rules: []
        }
      },
      model_list: [
        {
          model_name: "qwen2.5-coder:7b",
          provider: "ollama",
          model: "qwen2.5-coder:7b",
          api_base: "http://localhost:11434"
        }
      ],
      channel_list: {
        telegram: {
          enabled: false,
          type: "telegram",
          allow_from: ["@sipeed_user"],
          settings: {
            token: "env:PICOCLAW_TELEGRAM_TOKEN"
          }
        },
        discord: {
          enabled: true,
          type: "discord",
          allow_from: [],
          settings: {
            token: "env:DISCORD_BOT_TOKEN"
          }
        }
      },
      tools: {
        skills: { enabled: true },
        read_file: { enabled: true, mode: "bytes" },
        mcp: {
          enabled: true,
          servers: {
            everos: {
              enabled: true,
              transport: "stdio",
              command: "everos-mcp",
              args: [],
              env: {
                EVEROS_BASE_URL: "http://everos:8888",
                EVEROS_USER_ID: "picoclaw",
                EVEROS_MCP_TRANSPORT: "stdio"
              }
            }
          }
        }
      },
      heartbeat: {
        enabled: true,
        interval: 30
      },
      gateway: {
        host: "localhost",
        port: 8083,
        hot_reload: false,
        log_level: "info"
      }
    }, null, 2)
  }
};
