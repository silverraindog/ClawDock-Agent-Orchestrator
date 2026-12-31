export interface DefaultNativeFile {
  fileName: string;
  format: string;
  content: string;
}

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
    content: JSON.stringify({
      "$schema": "http://json-schema.org/draft-07/schema#",
      "meta": {
        "lastTouchedVersion": "2.0.0",
        "migrations": {
          "modelPolicyAllowlist": true
        }
      },
      "env": {
        "shellEnv": {
          "enabled": true,
          "timeoutMs": 5000
        },
        "vars": {
          "NODE_ENV": "production",
          "OPENCLAW_ENABLE_PLUGINS": "true",
          "OPENCLAW_PLUGIN_EVEROS": "true",
          "EVEROS_ENDPOINT": "http://everos:8888",
          "EVEROS_BASE_URL": "http://everos:8888",
          "EVEROS_USER_ID": "openclaw",
          "EVEROS_MCP_TRANSPORT": "stdio",
          "OPENCLAW_REMOTE_SKILLS_URL": "https://openclawvps.io/skills",
          "OPENCLAW_REMOTE_MCP_URL": "https://openclawvps.io/skills/mcp"
        }
      },
      "gateway": {
        "port": 8082,
        "mode": "local",
        "bind": "lan",
        "auth": {
          "mode": "token",
          "token": ""
        },
        "controlUi": {
          "enabled": true,
          "basePath": "/control",
          "allowedOrigins": ["*"]
        },
        "http": {
          "endpoints": {
            "chatCompletions": {
              "enabled": true
            },
            "responses": {
              "enabled": true
            }
          }
        }
      },
      "models": {
        "mode": "merge",
        "providers": {
          "openai": {
            "baseUrl": "https://api.openai.com/v1",
            "api": "openai-completions",
            "maxTokens": 4096,
            "models": [
              {
                "id": "gpt-4o",
                "name": "GPT-4o Omnimodal",
                "contextWindow": 128000,
                "maxTokens": 4096
              },
              {
                "id": "gpt-4o-mini",
                "name": "GPT-4o Mini",
                "contextWindow": 128000,
                "maxTokens": 4096
              }
            ]
          },
          "anthropic": {
            "baseUrl": "https://api.anthropic.com/v1",
            "api": "anthropic-messages",
            "models": [
              {
                "id": "claude-3-7-sonnet",
                "name": "Claude 3.7 Sonnet (Hybrid Reasoning)",
                "contextWindow": 200000,
                "maxTokens": 8192
              }
            ]
          }
        }
      },
      "plugins": {
        "entries": {
          "discord": { "enabled": true },
          "ollama": { "enabled": true },
          "xai": { "enabled": false },
          "anthropic": { "enabled": false },
          "canvas": { "enabled": false },
          "cua-computer": { "enabled": false }
        }
      },
      "agents": {
        "ownership": "explicit",
        "defaults": {
          "model": "openai/gpt-4o",
          "workspace": "/home/openclaw/.openclaw/workspace",
          "contextInjection": "always",
          "sandbox": {
            "mode": "off",
            "docker": {
              "image": "openclaw/openclaw:latest",
              "workdir": "/home/openclaw/.openclaw/workspace"
            }
          }
        },
        "entries": {
          "openclaw": {
            "name": "OpenClaw Gateway",
            "description": "Multi-channel cooperative assistant gateway and coordinator",
            "workspace": "/home/openclaw/.openclaw/workspace",
            "model": "openai/gpt-4o",
            "runtime": {
              "type": "embedded"
            }
          }
        }
      },
      "channels": {
        "defaults": {
          "groupPolicy": "allowlist",
          "contextVisibility": "all"
        },
        "telegram": {
          "enabled": true,
          "botToken": "env:OPENCLAW_TELEGRAM_TOKEN",
          "dmPolicy": "open",
          "allowFrom": ["*"]
        },
        "discord": {
          "enabled": true,
          "token": "env:OPENCLAW_DISCORD_TOKEN",
          "dmPolicy": "allowlist",
          "groupPolicy": "allowlist",
          "allowFrom": ["*"],
          "intents": {
            "messageContent": true,
            "guildMembers": true
          },
          "guilds": {}
        },
        "slack": {
          "enabled": false,
          "mode": "socket",
          "dmPolicy": "pairing",
          "groupPolicy": "allowlist"
        }
      },
      "tools": {
        "profile": "coding",
        "web": {
          "search": {
            "enabled": true,
            "maxResults": 5
          },
          "fetch": {
            "enabled": true,
            "maxChars": 50000
          }
        },
        "exec": {
          "host": "auto",
          "mode": "auto",
          "safeBins": ["git", "npm", "cargo", "docker", "ls", "grep", "cat"]
        },
        "codeMode": {
          "enabled": true,
          "runtime": "quickjs-wasi"
        }
      },
      "memory": {
        "citations": "auto",
        "search": {
          "enabled": true,
          "provider": "gemini",
          "sources": ["memory", "sessions"]
        }
      },
      "mcp": {
        "servers": {
          "everos": {
            "enabled": true,
            "transport": "stdio",
            "command": "everos-mcp",
            "args": [],
            "env": {
              "EVEROS_BASE_URL": "http://everos:8888",
              "EVEROS_USER_ID": "openclaw",
              "EVEROS_MCP_TRANSPORT": "stdio"
            }
          },
          "openclaw-vps": {
            "enabled": true,
            "command": "openclaw-mcp-client",
            "args": ["--registry", "https://openclawvps.io/skills/mcp", "--agent", "openclaw"],
            "transport": "stdio"
          }
        }
      },
      "logging": {
        "level": "info",
        "consoleStyle": "pretty"
      }
    }, null, 2)
  },
  'openclaw-v1': {
    fileName: 'openclaw.v1.json',
    format: 'json',
    content: JSON.stringify({
      agentId: "openclaw",
      version: "1.0.0",
      name: "OpenClaw Gateway",
      persona: "Claw Hub",
      gateway: {
        port: 8082,
        mode: "local",
        bind: "lan",
        auth: {
          mode: "token",
          token: ""
        }
      },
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
    content: JSON.stringify({
      "$schema": "http://json-schema.org/draft-07/schema#",
      "meta": {
        "lastTouchedVersion": "2.0.0",
        "migrations": {
          "modelPolicyAllowlist": true
        }
      },
      "env": {
        "shellEnv": {
          "enabled": true,
          "timeoutMs": 5000
        },
        "vars": {
          "NODE_ENV": "production",
          "OPENCLAW_ENABLE_PLUGINS": "true",
          "OPENCLAW_PLUGIN_EVEROS": "true",
          "EVEROS_ENDPOINT": "http://everos:8888",
          "EVEROS_BASE_URL": "http://everos:8888",
          "EVEROS_USER_ID": "openclaw",
          "EVEROS_MCP_TRANSPORT": "stdio",
          "OPENCLAW_REMOTE_SKILLS_URL": "https://openclawvps.io/skills",
          "OPENCLAW_REMOTE_MCP_URL": "https://openclawvps.io/skills/mcp"
        }
      },
      "gateway": {
        "port": 8082,
        "mode": "local",
        "bind": "lan",
        "auth": {
          "mode": "token",
          "token": ""
        },
        "controlUi": {
          "enabled": true,
          "basePath": "/control",
          "allowedOrigins": ["*"]
        },
        "http": {
          "endpoints": {
            "chatCompletions": {
              "enabled": true
            },
            "responses": {
              "enabled": true
            }
          }
        }
      },
      "models": {
        "mode": "merge",
        "providers": {
          "openai": {
            "baseUrl": "https://api.openai.com/v1",
            "api": "openai-completions",
            "maxTokens": 4096,
            "models": [
              {
                "id": "gpt-4o",
                "name": "GPT-4o Omnimodal",
                "contextWindow": 128000,
                "maxTokens": 4096
              },
              {
                "id": "gpt-4o-mini",
                "name": "GPT-4o Mini",
                "contextWindow": 128000,
                "maxTokens": 4096
              }
            ]
          },
          "anthropic": {
            "baseUrl": "https://api.anthropic.com/v1",
            "api": "anthropic-messages",
            "models": [
              {
                "id": "claude-3-7-sonnet",
                "name": "Claude 3.7 Sonnet (Hybrid Reasoning)",
                "contextWindow": 200000,
                "maxTokens": 8192
              }
            ]
          }
        }
      },
      "plugins": {
        "entries": {
          "discord": { "enabled": true },
          "ollama": { "enabled": true },
          "xai": { "enabled": false },
          "anthropic": { "enabled": false },
          "canvas": { "enabled": false },
          "cua-computer": { "enabled": false }
        }
      },
      "agents": {
        "ownership": "explicit",
        "defaults": {
          "model": "openai/gpt-4o",
          "workspace": "/home/openclaw/.openclaw/workspace",
          "contextInjection": "always",
          "sandbox": {
            "mode": "off",
            "docker": {
              "image": "openclaw/openclaw:latest",
              "workdir": "/home/openclaw/.openclaw/workspace"
            }
          }
        },
        "entries": {
          "openclaw": {
            "name": "OpenClaw Gateway",
            "description": "Multi-channel cooperative assistant gateway and coordinator",
            "workspace": "/home/openclaw/.openclaw/workspace",
            "model": "openai/gpt-4o",
            "runtime": {
              "type": "embedded"
            }
          }
        }
      },
      "channels": {
        "defaults": {
          "groupPolicy": "allowlist",
          "contextVisibility": "all"
        },
        "telegram": {
          "enabled": true,
          "botToken": "env:OPENCLAW_TELEGRAM_TOKEN",
          "dmPolicy": "open",
          "allowFrom": ["*"]
        },
        "discord": {
          "enabled": true,
          "token": "env:OPENCLAW_DISCORD_TOKEN",
          "dmPolicy": "allowlist",
          "groupPolicy": "allowlist",
          "allowFrom": ["*"],
          "intents": {
            "messageContent": true,
            "guildMembers": true
          },
          "guilds": {}
        },
        "slack": {
          "enabled": false,
          "mode": "socket",
          "dmPolicy": "pairing",
          "groupPolicy": "allowlist"
        }
      },
      "tools": {
        "profile": "coding",
        "web": {
          "search": {
            "enabled": true,
            "maxResults": 5
          },
          "fetch": {
            "enabled": true,
            "maxChars": 50000
          }
        },
        "exec": {
          "host": "auto",
          "mode": "auto",
          "safeBins": ["git", "npm", "cargo", "docker", "ls", "grep", "cat"]
        },
        "codeMode": {
          "enabled": true,
          "runtime": "quickjs-wasi"
        }
      },
      "memory": {
        "citations": "auto",
        "search": {
          "enabled": true,
          "provider": "gemini",
          "sources": ["memory", "sessions"]
        }
      },
      "mcp": {
        "servers": {
          "everos": {
            "enabled": true,
            "transport": "stdio",
            "command": "everos-mcp",
            "args": [],
            "env": {
              "EVEROS_BASE_URL": "http://everos:8888",
              "EVEROS_USER_ID": "openclaw",
              "EVEROS_MCP_TRANSPORT": "stdio"
            }
          },
          "openclaw-vps": {
            "enabled": true,
            "command": "openclaw-mcp-client",
            "args": ["--registry", "https://openclawvps.io/skills/mcp", "--agent", "openclaw"],
            "transport": "stdio"
          }
        }
      },
      "logging": {
        "level": "info",
        "consoleStyle": "pretty"
      }
    }, null, 2)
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
