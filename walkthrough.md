# Security Summary

**Reviewed Files**: 17
**Issues Resolved**: 3

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Hardcoded Tokens & Keys | `src/data/defaults.ts`, `src/utils/configParser.ts`, `src/App.tsx`, `src/components/GatewayTab.tsx`, `server.ts`, `vite.config.ts`, `python_backend/config_schema.py`, `python_backend/main.py`, `data/clawdock/*` | Multiple | Default gateway tokens, webhook bearer tokens, and sample MCP API keys/credentials were hardcoded as fallback string literals across frontend defaults, server helpers, and config templates. | High | Fixed | Removed all hardcoded secret and token literals, replaced static defaults with empty values or server-side environment variable lookups (`OPENCLAW_GATEWAY_TOKEN`, `HERMES_WEBHOOK_AUTH_TOKEN`, `ZEROCLAW_WEBHOOK_AUTH_TOKEN`, `CLAWDOCK_WEBHOOK_AUTH_TOKEN`, `ANTHROPIC_API_KEY`), and documented placeholders in `.env.example`. |
| Shell Command Interpolation | `server.ts`, `vite.config.ts` | 6423, 3538 | Container command execution (`docker exec` and `hermes config set`) interpolated container identifiers and command strings inside shell command strings. | High | Fixed | Switched to `execFileSync` with explicit argument arrays (`['exec', targetContainer, ...]`) and validated container identifiers against an allowlisted pattern (`SAFE_CONTAINER_REF_RE`). |
| Git Sync Command & Token Handling | `server.ts` | 8396 | `/api/github/sync` spawned `git` with `shell: true`, accepted unvalidated repository URLs/branch names, and could return raw personal access tokens in command logs. | High | Fixed | Disabled shell invocation (`shell: false`), enforced `https:` URL and strict branch name validation, passed raw argument arrays, and redacted any supplied token from captured stdout/stderr logs. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Environment Secret Boundaries | `.env.example`, `server.ts`, `python_backend/main.py` | Runtime tokens and provider API keys are loaded from server-side environment variables and never exposed as hardcoded literals in client or server code. |
| Outbound Webhook Protection | `server.ts`, `python_backend/main.py` | Discord webhook test and notification requests restrict hosts to official Discord domains and validate webhook path structure before forwarding. |
| Container Path & Input Validation | `server.ts`, `src/utils/agentGatewayTemplates.ts` | Container names, Docker images, skill IDs, and semantic versions are validated against strict regular expressions before filesystem writes or Docker CLI calls. |

## PoC Verification

### Hardcoded Gateway & Webhook Token Defaults

#### Summary
| Field | Value |
|---|---|
| Issue Type | Hardcoded Credentials & Secret Fallbacks |
| Impact | High |
| Affected File | `server.ts:6754`, `src/data/defaults.ts:453`, `python_backend/main.py:1938` |
| Test Scenario | Inspecting default generated configs (`DEFAULT_CONFIGS`, `DEFAULT_NATIVE_FILES`, `INITIAL_MCP_SERVERS`) and calling gateway onboarding/parsing without providing an explicit token. |

#### How It Was Fixed
Removed every static token and key string (`openclaw_hub_token`, `hermes_secret_token_99`, `zeroclaw_auth_key`, `picoclaw_token`, `secure_bearer_token`, `secret_token_123`, `ghp_example_token_hidden`, `BSA_example_key`, `benchmark-dummy-key`, `ollama-local`) from code and tracked config templates. Server-side handlers read `process.env` / `os.environ.get` instead, while client defaults remain empty until configured.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Default schemas load in `src/data/defaults.ts` and `data/clawdock/*` | All `authToken` / `token` / `apiKey` fields initialize empty |
| 2 | Server-side handlers in `server.ts` and `python_backend/main.py` resolve fallback gateway or webhook tokens | Reads `process.env` / `os.environ.get` with empty fallback |
| 3 | Regression suite `src/__tests__/noHardcodedSecrets.test.ts` asserts serialized defaults and rendered configs | **Handled Safely** — zero hardcoded secret strings present |

#### Conclusion
**Fix Verified** - Neither client bundles, native config templates, nor backend fallbacks contain hardcoded tokens or credential literals.

### Shell Interpolation in Container Exec & Git Sync

#### Summary
| Field | Value |
|---|---|
| Issue Type | Command Execution Injection & Log Exposure |
| Impact | High |
| Affected File | `server.ts:6423`, `server.ts:8396`, `vite.config.ts:3538` |
| Test Scenario | Submitting `repoUrl: "file:///etc/passwd"`, `branch: "--upload-pack=id"`, or `agentId: "hermes; id"` with a PAT token in `/api/github/sync` or `/api/agents/:id/exec`. |

#### How It Was Fixed
Replaced shell-enabled `execSync` / `spawn(..., { shell: true })` calls with argument-array `execFileSync` / `spawn(..., { shell: false })`, enforced HTTPS-only repository URLs and safe branch/container regexes, and redacted any supplied token from returned git output.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Payload arrives at `/api/github/sync` or `/api/agents/:id/exec` | Input enters handler |
| 2 | Checked by `SAFE_CONTAINER_REF_RE`, `new URL(repoUrl)`, and branch regex at `server.ts:8405` | Malformed URLs, flag-like branches, or unsafe container IDs rejected with HTTP 400 |
| 3 | Valid commands run via `execFileSync` / `spawn(..., { shell: false })` with `redact()` filtering tokens | **Handled Safely** — host shell cannot be invoked and tokens never appear in logs |

#### Conclusion
**Fix Verified** - User-supplied arguments cannot trigger host shell execution or leak git tokens in response logs.
