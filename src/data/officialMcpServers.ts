import { MCPServerConfig } from '../types';

/**
 * Official Model Context Protocol (MCP) Server Directory
 * Curated defaults for developer workflows across Git, Databases, Docker, Storage, and Search.
 */
export const OFFICIAL_MCP_REGISTRY: MCPServerConfig[] = [
  {
    id: 'official-mcp-github',
    name: 'GitHub MCP Server',
    vendor: 'GitHub / Anthropic',
    description:
      'Official MCP integration for GitHub. Search repositories, create pull requests, manage issues, inspect commits, and manipulate branches.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    category: 'Developer Tools',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@modelcontextprotocol/server-github',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/github',
    envRequirements: [
      {
        name: 'GITHUB_PERSONAL_ACCESS_TOKEN',
        description: 'GitHub Personal Access Token with repo and read:org scopes.',
        placeholder: 'ghp_xxxxxxxxxxxxxxxxxxxx',
        required: true
      }
    ],
    toolsProvided: [
      'create_or_update_file',
      'search_repositories',
      'create_issue',
      'get_issue',
      'create_pull_request',
      'list_commits',
      'search_code'
    ]
  },
  {
    id: 'official-mcp-git',
    name: 'Git MCP Server',
    vendor: 'Model Context Protocol',
    description:
      'Read, search, diff, stage, and commit directly against local Git repositories inside agent workspaces.',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-git', '--repository', '/workspace'],
    category: 'Developer Tools',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: 'mcp-server-git',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/git',
    toolsProvided: [
      'git_status',
      'git_diff_unstaged',
      'git_diff_staged',
      'git_commit',
      'git_add',
      'git_log',
      'git_show'
    ]
  },
  {
    id: 'official-mcp-postgres',
    name: 'PostgreSQL MCP Server',
    vendor: 'Model Context Protocol',
    description:
      'Read-only schema inspection and safe SQL querying against PostgreSQL instances for analytics and debugging.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost/mydb'],
    category: 'Databases',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@modelcontextprotocol/server-postgres',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/postgres',
    envRequirements: [
      {
        name: 'POSTGRES_CONNECTION_STRING',
        description: 'PostgreSQL URI passed as the server connection argument.',
        placeholder: 'postgresql://user:password@localhost:5432/dbname',
        required: true
      }
    ],
    toolsProvided: ['query', 'list_tables', 'describe_table']
  },
  {
    id: 'official-mcp-sqlite',
    name: 'SQLite MCP Server',
    vendor: 'Model Context Protocol',
    description:
      'Execute SQL queries, inspect tables, and store structured business insights against embedded SQLite databases.',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-sqlite', '--db-path', '/data/sqlite/clawdock.db'],
    category: 'Databases',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: 'mcp-server-sqlite',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/sqlite',
    toolsProvided: ['read_query', 'write_query', 'create_table', 'list_tables', 'describe_table']
  },
  {
    id: 'official-mcp-docker',
    name: 'Docker Engine MCP Server',
    vendor: 'Docker Community / ClawDock',
    description:
      'Manage Docker containers, inspect daemon status, tail container logs, and pull images through scoped socket controls.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-docker'],
    category: 'Cloud & Infrastructure',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@modelcontextprotocol/server-docker',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/docker/mcp-servers',
    envRequirements: [
      {
        name: 'DOCKER_HOST',
        description: 'Docker socket or TCP endpoint (defaults to unix:///tmp/clawdock.sock).',
        placeholder: 'unix:///tmp/clawdock.sock',
        defaultValue: 'unix:///tmp/clawdock.sock',
        required: false
      }
    ],
    toolsProvided: ['docker_ps', 'container_logs', 'container_inspect', 'restart_container', 'pull_image']
  },
  {
    id: 'official-mcp-filesystem',
    name: 'Filesystem MCP Server',
    vendor: 'Model Context Protocol',
    description:
      'Secure sandboxed filesystem access for reading, writing, searching, and inspecting directory trees within allowed paths.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '/workspace'],
    category: 'System & Storage',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@modelcontextprotocol/server-filesystem',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem',
    toolsProvided: [
      'read_file',
      'read_multiple_files',
      'write_file',
      'edit_file',
      'create_directory',
      'list_directory',
      'search_files'
    ]
  },
  {
    id: 'official-mcp-brave-search',
    name: 'Brave Search MCP Server',
    vendor: 'Brave / Model Context Protocol',
    description:
      'Real-time web and local business search powered by the Brave Search API for live documentation and fact lookups.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-brave-search'],
    category: 'Web & Search',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@modelcontextprotocol/server-brave-search',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/brave-search',
    envRequirements: [
      {
        name: 'BRAVE_API_KEY',
        description: 'Brave Search API subscription token.',
        placeholder: 'BSAxxxxxxxxxxxxxxxxxxxx',
        required: true
      }
    ],
    toolsProvided: ['brave_web_search', 'brave_local_search']
  },
  {
    id: 'official-mcp-fetch',
    name: 'Web Fetch MCP Server',
    vendor: 'Model Context Protocol',
    description:
      'Retrieve web pages and convert HTML documents into clean markdown suitable for LLM context windows.',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    category: 'Web & Search',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: 'mcp-server-fetch',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch',
    toolsProvided: ['fetch']
  },
  {
    id: 'official-mcp-puppeteer',
    name: 'Puppeteer Browser MCP Server',
    vendor: 'Model Context Protocol',
    description:
      'Headless Chromium automation for UI verification, screenshots, DOM inspection, and end-to-end web interaction.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-puppeteer'],
    category: 'Developer Tools',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@modelcontextprotocol/server-puppeteer',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/puppeteer',
    toolsProvided: [
      'puppeteer_navigate',
      'puppeteer_screenshot',
      'puppeteer_click',
      'puppeteer_fill',
      'puppeteer_evaluate'
    ]
  },
  {
    id: 'official-mcp-sequential-thinking',
    name: 'Sequential Thinking MCP Server',
    vendor: 'Model Context Protocol',
    description:
      'Structured reflective reasoning server enabling dynamic multi-step problem decomposition and hypothesis revision.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
    category: 'Developer Tools',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@modelcontextprotocol/server-sequential-thinking',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking',
    toolsProvided: ['sequentialthinking']
  },
  {
    id: 'official-mcp-memory',
    name: 'Knowledge Graph Memory MCP',
    vendor: 'Model Context Protocol',
    description:
      'Persistent entity-relation knowledge graph enabling cross-session recall of facts, preferences, and project structure.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
    category: 'Memory & State',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@modelcontextprotocol/server-memory',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory',
    toolsProvided: [
      'create_entities',
      'create_relations',
      'add_observations',
      'search_nodes',
      'open_nodes',
      'read_graph'
    ]
  },
  {
    id: 'official-mcp-slack',
    name: 'Slack Workspace MCP Server',
    vendor: 'Model Context Protocol',
    description:
      'List channels, read thread histories, post status messages, and add reactions across Slack workspaces.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-slack'],
    category: 'Communication',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@modelcontextprotocol/server-slack',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/slack',
    envRequirements: [
      {
        name: 'SLACK_BOT_TOKEN',
        description: 'Slack Bot User OAuth Token (xoxb-...).',
        placeholder: 'xoxb-xxxxxxxxxxxx-xxxxxxxxxxxx',
        required: true
      },
      {
        name: 'SLACK_TEAM_ID',
        description: 'Slack Workspace Team ID (starts with T).',
        placeholder: 'T0123456789',
        required: true
      }
    ],
    toolsProvided: ['slack_list_channels', 'slack_post_message', 'slack_reply_to_thread', 'slack_get_channel_history']
  },
  {
    id: 'official-mcp-cloudflare',
    name: 'Cloudflare Workers & KV MCP',
    vendor: 'Cloudflare',
    description:
      'Deploy and manage Cloudflare Workers, KV namespaces, D1 SQLite databases, and R2 object buckets.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@cloudflare/mcp-server-cloudflare'],
    category: 'Cloud & Infrastructure',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@cloudflare/mcp-server-cloudflare',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/cloudflare/mcp-server-cloudflare',
    envRequirements: [
      {
        name: 'CLOUDFLARE_API_TOKEN',
        description: 'Cloudflare API token with Workers/KV/D1 permissions.',
        placeholder: 'cf_token_xxxxxxxx',
        required: true
      },
      {
        name: 'CLOUDFLARE_ACCOUNT_ID',
        description: 'Target Cloudflare Account ID.',
        placeholder: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
        required: true
      }
    ],
    toolsProvided: ['worker_list', 'kv_get', 'kv_put', 'd1_query', 'r2_list_objects']
  },
  {
    id: 'official-mcp-sentry',
    name: 'Sentry Error Tracking MCP',
    vendor: 'Sentry / Model Context Protocol',
    description:
      'Inspect production exceptions, stack traces, and release regressions directly from Sentry.',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-sentry'],
    category: 'Developer Tools',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: 'mcp-server-sentry',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/sentry',
    envRequirements: [
      {
        name: 'SENTRY_AUTH_TOKEN',
        description: 'Sentry user authentication token with event:read and project:read.',
        placeholder: 'sntrys_xxxxxxxxxxxx',
        required: true
      }
    ],
    toolsProvided: ['get_sentry_issue', 'list_project_issues']
  },
  {
    id: 'official-mcp-gdrive',
    name: 'Google Drive MCP Server',
    vendor: 'Model Context Protocol',
    description:
      'Search and read files, Google Docs, and spreadsheets directly inside Google Drive.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-gdrive'],
    category: 'Productivity & Finance',
    enabled: false,
    status: 'disconnected',
    isOfficial: true,
    packageOrRepo: '@modelcontextprotocol/server-gdrive',
    sourceUrl: 'https://mcpservers.org/official',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/gdrive',
    toolsProvided: ['search', 'read_file']
  }
];

export const OFFICIAL_MCP_CATEGORIES: string[] = [
  'All',
  'Developer Tools',
  'Databases',
  'System & Storage',
  'Web & Search',
  'Productivity & Finance',
  'Communication',
  'Cloud & Infrastructure',
  'Memory & State'
];
