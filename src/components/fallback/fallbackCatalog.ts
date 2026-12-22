export interface ProviderAliasOption {
  id: string;
  label: string;
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  isLocal: boolean;
  category: 'local' | 'cloud' | 'custom';
  description: string;
  badge: string;
  color: string;
}

export const PROVIDER_ALIASES: ProviderAliasOption[] = [
  {
    id: 'local-ollama',
    label: 'Local Ollama (192.168.1.49 / Local LAN)',
    defaultBaseUrl: 'http://192.168.1.49:11434',
    requiresApiKey: false,
    isLocal: true,
    category: 'local',
    description: 'Direct connection to local edge server. No API keys or external credits required.',
    badge: 'Zero-Key Local LAN',
    color: 'emerald',
  },
  {
    id: 'local-vllm',
    label: 'Local vLLM / SGLang / llama.cpp',
    defaultBaseUrl: 'http://127.0.0.1:8000/v1',
    requiresApiKey: false,
    isLocal: true,
    category: 'local',
    description: 'High-throughput local vLLM / llama-box OpenAI-compatible server.',
    badge: 'Local OpenAI-Compat',
    color: 'teal',
  },
  {
    id: 'remote-openrouter',
    label: 'OpenRouter Gateway',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    requiresApiKey: true,
    isLocal: false,
    category: 'cloud',
    description: 'Unified gateway for DeepSeek, Meta Llama, Mistral, and Claude models.',
    badge: 'OPENROUTER_API_KEY',
    color: 'indigo',
  },
  {
    id: 'remote-openai',
    label: 'OpenAI Cloud (Official)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    requiresApiKey: true,
    isLocal: false,
    category: 'cloud',
    description: 'Direct connection to OpenAI GPT-4o, o3-mini, and Codex endpoints.',
    badge: 'OPENAI_API_KEY',
    color: 'sky',
  },
  {
    id: 'remote-anthropic',
    label: 'Anthropic Claude API',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    requiresApiKey: true,
    isLocal: false,
    category: 'cloud',
    description: 'Claude 3.7 Sonnet, Claude 3.5 Haiku, and Claude Opus models.',
    badge: 'ANTHROPIC_API_KEY',
    color: 'amber',
  },
  {
    id: 'remote-gemini',
    label: 'Google Gemini API',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    requiresApiKey: true,
    isLocal: false,
    category: 'cloud',
    description: 'Gemini 2.5 Pro, Flash, and Thinking models.',
    badge: 'GEMINI_API_KEY',
    color: 'blue',
  },
  {
    id: 'remote-groq',
    label: 'Groq Cloud LPU',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    requiresApiKey: true,
    isLocal: false,
    category: 'cloud',
    description: 'Ultra low-latency inference on LPUs.',
    badge: 'GROQ_API_KEY',
    color: 'orange',
  },
  {
    id: 'custom',
    label: 'Custom Private Gateway',
    defaultBaseUrl: 'http://localhost:8080/v1',
    requiresApiKey: false,
    isLocal: true,
    category: 'custom',
    description: 'Custom proxy, reverse-tunnel, or self-hosted enterprise endpoint.',
    badge: 'Custom Endpoint',
    color: 'purple',
  },
];

export const FALLBACK_PROVIDER_OPTIONS = [
  { id: 'ollama', label: 'Local Ollama (LAN 192.168.1.49)', defaultBaseUrl: 'http://192.168.1.49:11434', requiresKey: false, badge: 'LAN Edge' },
  { id: 'openrouter', label: 'OpenRouter Gateway (DeepSeek / Claude)', defaultBaseUrl: 'https://openrouter.ai/api/v1', requiresKey: true, badge: 'Cloud Gateway' },
  { id: 'anthropic', label: 'Anthropic Claude Official', defaultBaseUrl: 'https://api.anthropic.com/v1', requiresKey: true, badge: 'Cloud Frontier' },
  { id: 'openai', label: 'OpenAI (GPT-4o / o3-mini)', defaultBaseUrl: 'https://api.openai.com/v1', requiresKey: true, badge: 'Cloud Official' },
  { id: 'gemini', label: 'Google Gemini 2.5', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta', requiresKey: true, badge: 'Cloud AI' },
  { id: 'groq', label: 'Groq LPU (Ultra Fast)', defaultBaseUrl: 'https://api.groq.com/openai/v1', requiresKey: true, badge: 'Fast Inference' },
  { id: 'custom', label: 'Custom Endpoint', defaultBaseUrl: 'http://127.0.0.1:8000/v1', requiresKey: false, badge: 'Custom Gateway' },
];
