/**
 * Agent configuration save orchestration, container config file synchronization,
 * container restart propagation, and PicoClaw pre-start sanitization.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import YAML from 'yaml';
import * as TOML from 'smol-toml';

import {
  convertLegacyVersionToInt,
  sanitizeConfigPreSave,
  sanitizePicoClawNativeObjectServer,
  sanitizeRawConfigContentPreSave,
} from '../src/utils/backendConfigMigration';
import { mergeZeroClawTomlConfig } from '../src/utils/configParser';
import { resolveHermesConfigPaths, type AgentConfigRuntimeDeps } from './agentRuntimeDefaults';
import { DEFAULT_NATIVE_FILES } from './defaultNativeFiles';
import { AGENT_CONTAINER_MAPPING, getDockerExecEnv, hasDockerControlChannel } from './dockerControl';
import { isSafeContainerPath, isSafeContainerRef, runDockerFileSync } from './dockerExec';
import { resolveRuntimeConfigSecrets } from './discordHelpers';
import { normalizeEverosUrlServer, syncAgentEverosEnvVarsServer } from './everosHelpers';
import { loadClawdockPersistence, mergePersistenceSafelyServer } from './persistence';

export function createAgentConfigSaveHandler(
  deps: AgentConfigRuntimeDeps,
  getAgentConfigData: (agentId: string, requestedFormatVersion?: string) => any
): {
  handleSaveAgentConfig: express.RequestHandler;
  sanitizePicoClawRuntimeFilesBeforeStartServer: () => void;
} {
  const handleSaveAgentConfig: express.RequestHandler = (req, res) => {
    const agentStates = deps.getAgentStates();
    const agentId = req.params.id;
    const { nativeContent: rawNativeContent, restartContainer, config: incomingConfig } = req.body || {};
    const hasRawNativeContent = typeof rawNativeContent === 'string' && rawNativeContent.trim().length > 0;
    const preSaveSanitizedFields: string[] = [];
    const runtimeSecretOverrides: Record<string, string> = {};

    const discordInput = incomingConfig?.channels?.discord;
    if (discordInput && typeof discordInput === 'object') {
      const syncRes = deps.syncAgentDiscordEnvVarsServer(agentId, discordInput, {
        ensureTemplateKeys: Boolean(
          discordInput.enabled || agentId === 'picoclaw' || agentId === 'zeroclaw' || agentId === 'openclaw'
        ),
      });
      Object.assign(runtimeSecretOverrides, syncRes.runtimeOverrides);
    }
    const storageInput = incomingConfig?.storage;
    if (storageInput && typeof storageInput === 'object') {
      const normalizedStorage = {
        ...storageInput,
        vectorDbUrl: normalizeEverosUrlServer(storageInput.vectorDbUrl, storageInput.memoryBackend || 'everos'),
      };
      if (normalizedStorage.memoryBackend === 'everos' || normalizedStorage.syncWithEverOS) {
        syncAgentEverosEnvVarsServer(agentId, normalizedStorage, { onlyIfMissing: false });
      }
    }

    let config = incomingConfig;
    if (config && typeof config === 'object') {
      const configSanitization = sanitizeConfigPreSave(config, agentId);
      config = configSanitization.sanitized;
      preSaveSanitizedFields.push(...configSanitization.sanitizedFields);
      if ((agentId === 'picoclaw' || agentId === 'zeroclaw') && typeof config.version === 'string') {
        config = {
          ...config,
          version: convertLegacyVersionToInt(config.version, agentId),
        };
      }
    }

    if (agentId === 'zeroclaw' && hasRawNativeContent) {
      return res
        .status(409)
        .json({ success: false, error: 'Use ZeroClaw repair preview to review and apply native configuration changes.' });
    }
    if (agentId === 'picoclaw' && hasRawNativeContent) {
      try {
        const parsedPico = JSON.parse(rawNativeContent);
        if (!parsedPico || typeof parsedPico !== 'object' || Array.isArray(parsedPico)) {
          return res.status(400).json({ success: false, error: 'PicoClaw nativeContent must be a valid JSON object.' });
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : 'syntax error';
        return res.status(400).json({ success: false, error: `Invalid PicoClaw JSON: ${msg}` });
      }
    }

    if (typeof rawNativeContent !== 'string' && !config) {
      return res.status(400).json({ success: false, error: 'nativeContent string or config object is required' });
    }

    const def = DEFAULT_NATIVE_FILES[agentId] || DEFAULT_NATIVE_FILES['hermes-agent'];
    const nativeFileName = def.fileName;
    const absPath = `/data/clawdock/${nativeFileName}`;
    const relPath = path.join(process.cwd(), 'data', 'clawdock', nativeFileName);

    let nativeContent = rawNativeContent;
    const ensureOpenClawGateway = (obj: any) => {
      if (agentId !== 'openclaw' || !obj || typeof obj !== 'object') return obj;
      const persistData = loadClawdockPersistence();
      const persistGw = persistData?.gateway || persistData?.configs?.openclaw?.gateway;
      let fileBase: Record<string, any> = {};
      for (const cand of [
        relPath,
        absPath,
        '/home/openclaw/.openclaw/openclaw.json',
        '/opt/bots/home/openclaw/openclaw.json',
      ]) {
        try {
          if (fs.existsSync(cand)) {
            const existing = JSON.parse(fs.readFileSync(cand, 'utf8'));
            if (existing && typeof existing === 'object') {
              fileBase = existing;
              break;
            }
          }
        } catch {}
      }
      const mergedRaw = {
        ...fileBase,
        ...obj,
        gateway: {
          port: 8082,
          mode: 'local',
          bind: 'lan',
          auth: { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' },
          ...(fileBase.gateway && typeof fileBase.gateway === 'object' ? fileBase.gateway : {}),
          ...(persistGw && typeof persistGw === 'object' ? persistGw : {}),
          ...(obj.gateway && typeof obj.gateway === 'object' ? obj.gateway : {}),
        },
      };
      return deps.sanitizeOpenClawNativeObjectServer(mergedRaw, persistGw);
    };

    if (agentId === 'openclaw') {
      if (hasRawNativeContent && nativeContent.trim().startsWith('{')) {
        try {
          const cleanedNative = ensureOpenClawGateway(JSON.parse(nativeContent));
          nativeContent = JSON.stringify(cleanedNative, null, 2);
        } catch {}
      } else if (config) {
        const cleanedNative = ensureOpenClawGateway(config);
        nativeContent = JSON.stringify(cleanedNative, null, 2);
      }
    } else if (config && !hasRawNativeContent) {
      const effectiveConfig = ensureOpenClawGateway(config);
      if (def.format === 'yaml') {
        if (agentId === 'hermes-agent') {
          nativeContent = deps.generateHermesYaml(effectiveConfig);
        } else {
          try {
            nativeContent = YAML.stringify(effectiveConfig);
          } catch {
            nativeContent = JSON.stringify(effectiveConfig, null, 2);
          }
        }
      } else if (def.format === 'toml') {
        if (agentId === 'zeroclaw') {
          nativeContent = deps.generateZeroClawToml(effectiveConfig);
        } else {
          try {
            nativeContent = TOML.stringify(effectiveConfig);
          } catch {
            nativeContent = deps.generateZeroClawToml(effectiveConfig);
          }
        }
      } else if (def.format === 'json') {
        if (agentId === 'picoclaw') {
          nativeContent = deps.generatePicoClawJsonServer(effectiveConfig, [
            relPath,
            absPath,
            '/home/picoclaw/.picoclaw/config.json',
            '/home/picoclaw/config.json',
          ]);
        } else {
          nativeContent = JSON.stringify(effectiveConfig, null, 2);
        }
      }
    } else if (nativeContent && nativeContent.trim().startsWith('{')) {
      try {
        const parsed = ensureOpenClawGateway(JSON.parse(nativeContent));
        if (def.format === 'yaml') {
          if (agentId === 'hermes-agent') {
            nativeContent = deps.generateHermesYaml(parsed);
          } else {
            nativeContent = YAML.stringify(parsed);
          }
        } else if (def.format === 'toml') {
          if (agentId === 'zeroclaw') {
            nativeContent = deps.generateZeroClawToml(parsed);
          } else {
            try {
              nativeContent = TOML.stringify(parsed);
            } catch {
              nativeContent = deps.generateZeroClawToml(parsed);
            }
          }
        } else if (def.format === 'json') {
          if (agentId === 'picoclaw') {
            nativeContent = deps.generatePicoClawJsonServer(parsed, [
              relPath,
              absPath,
              '/home/picoclaw/.picoclaw/config.json',
              '/home/picoclaw/config.json',
            ]);
          } else {
            nativeContent = JSON.stringify(parsed, null, 2);
          }
        }
      } catch {}
    }

    const execLogs: string[] = [];
    const hasDockerSocket = hasDockerControlChannel();

    if (typeof nativeContent === 'string' && nativeContent.trim()) {
      const rawFormat = (def.format === 'toml' || def.format === 'yaml' ? def.format : 'json') as
        | 'json'
        | 'toml'
        | 'yaml';
      const rawSanitized = sanitizeRawConfigContentPreSave(nativeContent, rawFormat, agentId);
      if (rawSanitized.modified) {
        nativeContent = rawSanitized.content;
        for (const f of rawSanitized.sanitizedFields) {
          if (!preSaveSanitizedFields.includes(f)) {
            preSaveSanitizedFields.push(f);
          }
        }
      }
    }

    if (preSaveSanitizedFields.length > 0) {
      execLogs.push(`Pre-save filter sanitized ${preSaveSanitizedFields.length} credential field(s).`);
      try {
        deps.configMigrator.recordRuntimeSanitization(agentId, `data/clawdock/${nativeFileName}`, preSaveSanitizedFields);
      } catch {}
    }

    try {
      try {
        fs.mkdirSync('/data/clawdock', { recursive: true });
      } catch {}
      try {
        fs.mkdirSync(path.dirname(relPath), { recursive: true });
      } catch {}

      let wroteStoreFile = false;
      let lastStoreWriteError: unknown = null;
      try {
        fs.writeFileSync(absPath, nativeContent, 'utf8');
        wroteStoreFile = true;
      } catch (err) {
        lastStoreWriteError = err;
      }
      try {
        fs.writeFileSync(relPath, nativeContent, 'utf8');
        wroteStoreFile = true;
      } catch (err) {
        lastStoreWriteError = err;
      }
      if (!wroteStoreFile) {
        throw new Error(
          `Failed to write ${nativeFileName} to disk: ${lastStoreWriteError instanceof Error ? lastStoreWriteError.message : 'permission denied or read-only filesystem'}`
        );
      }

      let runtimeZeroClawContent = nativeContent;
      let runtimePicoContent = nativeContent;
      let runtimeOpenClawContent = nativeContent;
      const hermesPaths = agentId === 'hermes-agent' ? resolveHermesConfigPaths() : null;
      try {
        const homeTargets: Record<string, string[]> = {
          'hermes-agent': hermesPaths ? hermesPaths.writeTargets : ['/home/hermes-agent/config.yaml'],
          zeroclaw: ['/home/zeroclaw/config.toml', '/opt/bots/home/zeroclaw/config.toml', '/home/zeroclaw/.zeroclaw/config.toml'],
          openclaw: [
            '/home/openclaw/.openclaw/openclaw.json',
            '/home/openclaw/.openclaw/config.json',
            '/home/openclaw/openclaw.json',
            '/home/openclaw/config.json',
            '/opt/bots/home/openclaw/.openclaw/openclaw.json',
            '/opt/bots/home/openclaw/.openclaw/config.json',
            '/opt/bots/home/openclaw/openclaw.json',
            '/opt/bots/home/openclaw/config.json',
            '/data/configs/openclaw.json',
          ],
          picoclaw: [
            '/home/picoclaw/.picoclaw/config.json',
            '/home/picoclaw/config.json',
            '/opt/bots/home/picoclaw/.picoclaw/config.json',
            '/home/sipeed/.picoclaw/config.json',
          ],
        };
        const containerNativeContent =
          agentId === 'picoclaw'
            ? resolveRuntimeConfigSecrets(
                deps.ensurePicoclawDiscordChannelJsonServer(nativeContent, discordInput, runtimeSecretOverrides),
                agentId,
                runtimeSecretOverrides
              )
            : agentId === 'openclaw'
              ? deps.resolveOpenClawRuntimeContentServer(nativeContent, runtimeSecretOverrides, discordInput)
              : agentId === 'zeroclaw' && discordInput && typeof discordInput === 'object'
                ? deps.resolveZeroClawRuntimeTomlSecretsServer(nativeContent, discordInput, runtimeSecretOverrides, {
                    preserveExistingIfEmpty: true,
                  })
                : nativeContent;
        if (agentId === 'zeroclaw') runtimeZeroClawContent = containerNativeContent;
        else if (agentId === 'picoclaw') runtimePicoContent = containerNativeContent;
        else if (agentId === 'openclaw') runtimeOpenClawContent = containerNativeContent;

        const homeRoot = `/home/${agentId}`;
        for (const targetFile of homeTargets[agentId] || []) {
          if (agentId === 'zeroclaw' && targetFile.endsWith('/.zeroclaw/config.toml') && !fs.existsSync(targetFile)) {
            continue;
          }
          if (
            agentId === 'hermes-agent' &&
            hermesPaths &&
            targetFile !== hermesPaths.explicitOverride &&
            (targetFile.includes('/.hermes/') || targetFile.startsWith('/home/sargus/')) &&
            !fs.existsSync(targetFile)
          ) {
            continue;
          }
          const isExplicitHermesTarget = Boolean(hermesPaths?.explicitOverride && targetFile === hermesPaths.explicitOverride);
          const isPersistStoreTarget = agentId === 'openclaw' && targetFile.startsWith('/data/configs/');
          const parentUserDir = targetFile.startsWith('/opt/bots/home/')
            ? targetFile.split('/').slice(0, 5).join('/')
            : targetFile.split('/').slice(0, 3).join('/');
          if (
            (isExplicitHermesTarget && fs.existsSync(path.dirname(targetFile))) ||
            fs.existsSync(parentUserDir) ||
            (parentUserDir === homeRoot && fs.existsSync(homeRoot))
          ) {
            try {
              fs.mkdirSync(path.dirname(targetFile), { recursive: true });
              let contentToWrite = isPersistStoreTarget ? nativeContent : containerNativeContent;
              if (agentId === 'zeroclaw') {
                const existingTargetRaw = fs.existsSync(targetFile) ? fs.readFileSync(targetFile, 'utf8') : '';
                const mergedTarget =
                  existingTargetRaw && config
                    ? mergeZeroClawTomlConfig(existingTargetRaw, config, { preserveSecrets: true })
                    : existingTargetRaw || containerNativeContent;
                contentToWrite =
                  discordInput && typeof discordInput === 'object'
                    ? deps.resolveZeroClawRuntimeTomlSecretsServer(mergedTarget, discordInput, runtimeSecretOverrides, {
                        preserveExistingIfEmpty: true,
                      })
                    : mergedTarget;
                runtimeZeroClawContent = contentToWrite;
              }
              fs.writeFileSync(targetFile, contentToWrite, 'utf8');
              if (agentId === 'picoclaw' || agentId === 'zeroclaw' || (agentId === 'openclaw' && !isPersistStoreTarget)) {
                fs.chmodSync(targetFile, 0o600);
              }
              execLogs.push(`Synced native config to ${targetFile}`);
            } catch {}
          }
        }
      } catch {}

      try {
        const persist = loadClawdockPersistence();
        const parsedConfig = getAgentConfigData(agentId);
        const baseSchema: any = parsedConfig && parsedConfig.configSchema ? parsedConfig.configSchema : {};
        const mergedConfig = config
          ? {
              ...baseSchema,
              ...config,
              ...(agentId === 'openclaw'
                ? {
                    gateway: {
                      port: 8082,
                      mode: 'local',
                      bind: 'lan',
                      auth: { mode: 'token', token: process.env.OPENCLAW_GATEWAY_TOKEN || '' },
                      ...(baseSchema.gateway || {}),
                      ...(persist?.gateway || {}),
                      ...(persist?.configs?.openclaw?.gateway || {}),
                      ...(config.gateway || {}),
                    },
                  }
                : {}),
              fallback: {
                ...(baseSchema.fallback || {}),
                ...(config.fallback || {}),
              },
            }
          : baseSchema;
        const patch: Record<string, any> = {
          configs: {
            [agentId]: mergedConfig,
          },
        };
        if (agentId === 'openclaw' && mergedConfig?.gateway) {
          patch.gateway = mergedConfig.gateway;
        }
        const contextLabel = `${req.method} /api/agents/${agentId}/config`;
        const { next, isGatewayWrite } = mergePersistenceSafelyServer(persist, patch, contextLabel);
        deps.saveClawdockPersistence(next, contextLabel, isGatewayWrite);
      } catch (e) {
        console.error('Failed to update persistence store:', e);
      }

      const targetModel = config?.model?.model || (agentId === 'hermes-agent' ? 'gemma4-soul:latest' : 'default');
      const targetProvider = config?.model?.provider || (agentId === 'hermes-agent' ? 'custom' : 'default');
      const targetApiKey = config?.model?.apiKey || '';

      let containerRestarted = false;
      let matchedContainerName = '';
      let matchedContainerId = '';
      const shouldRestart = restartContainer !== false;

      if (hasDockerSocket) {
        const boundName = agentStates[agentId]?.containerName;
        const rawBoundId = agentStates[agentId]?.containerId;
        const boundId = rawBoundId && !rawBoundId.startsWith('c_') ? rawBoundId : undefined;
        const defaultCandidates = AGENT_CONTAINER_MAPPING[agentId] || [agentId];
        const candidateSet = new Set<string>(
          [boundName, boundId, ...defaultCandidates, agentId].filter((v): v is string => Boolean(v && v.trim()))
        );

        try {
          const keyword = agentId.replace('-agent', '').toLowerCase();
          const psNames = runDockerFileSync(['ps', '-a', '--format', '{{.Names}}'], {
            timeout: 2500,
            stdio: ['ignore', 'pipe', 'ignore'],
            env: getDockerExecEnv(),
          })
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean);
          for (const n of psNames) {
            const low = n.toLowerCase();
            if (low.includes(keyword) && !low.includes('clawdock')) {
              candidateSet.add(n);
            }
          }
        } catch {}

        const candidateContainers = Array.from(candidateSet);

        for (const cName of candidateContainers) {
          try {
            let exists = false;
            let isRunning = false;
            let resolvedId = '';
            if (!isSafeContainerRef(cName)) continue;
            try {
              const inspectOut = runDockerFileSync(['inspect', '-f', '{{.State.Running}},{{.Id}},{{.Name}}', cName], {
                timeout: 2000,
                stdio: ['ignore', 'pipe', 'ignore'],
                env: getDockerExecEnv(),
              }).trim();
              if (inspectOut) {
                exists = true;
                const [runningStr, fullId, rawName] = inspectOut.split(',');
                isRunning = runningStr === 'true';
                resolvedId = (fullId || '').slice(0, 12);
                matchedContainerName = (rawName || cName).replace(/^\//, '') || cName;
                matchedContainerId = resolvedId || cName;
              }
            } catch {}

            if (!exists) continue;

            if (isRunning) {
              execLogs.push(`Found active running container ${matchedContainerName}`);
              if (!isSafeContainerRef(matchedContainerName)) continue;
              if (agentId === 'hermes-agent') {
                const hermesExecTarget =
                  hermesPaths && isSafeContainerPath(hermesPaths.primaryPath)
                    ? hermesPaths.primaryPath
                    : '/home/hermes-agent/config.yaml';
                try {
                  runDockerFileSync(
                    [
                      'exec',
                      '-i',
                      matchedContainerName,
                      'sh',
                      '-c',
                      'target="$1"; mkdir -p "$(dirname "$target")" && cat > "$target" && for extra in /home/hermes-agent/.hermes/config.yaml /root/.hermes/config.yaml /opt/hermes/config.yaml /etc/hermes/config.yaml /home/sargus/.hermes-data/config.yaml /home/sargus/.hermes/config.yaml; do if [ "$extra" != "$target" ] && [ -f "$extra" ]; then cp "$target" "$extra"; fi; done',
                      '_',
                      hermesExecTarget,
                    ],
                    {
                      input: nativeContent,
                      timeout: 4000,
                      stdio: ['pipe', 'pipe', 'ignore'],
                      env: getDockerExecEnv(),
                    }
                  );
                  execLogs.push(`Wrote ${hermesExecTarget} configuration to container ${matchedContainerName}`);
                } catch (e: unknown) {
                  execLogs.push(`Failed to write config into container: ${e instanceof Error ? e.message : String(e)}`);
                }

                if (targetModel) {
                  try {
                    execFileSync('docker', ['exec', matchedContainerName, 'hermes', 'config', 'set', 'model', String(targetModel)], {
                      encoding: 'utf8',
                      timeout: 3000,
                      stdio: ['ignore', 'pipe', 'ignore'],
                      env: getDockerExecEnv(),
                    });
                    execLogs.push(`Executed: docker exec ${matchedContainerName} hermes config set model`);
                  } catch (e: unknown) {
                    execLogs.push(`Failed to set model via CLI: ${e instanceof Error ? e.message : String(e)}`);
                  }
                }
                if (targetProvider) {
                  try {
                    execFileSync(
                      'docker',
                      ['exec', matchedContainerName, 'hermes', 'config', 'set', 'provider', String(targetProvider)],
                      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() }
                    );
                    execLogs.push(`Executed: docker exec ${matchedContainerName} hermes config set provider`);
                  } catch (e: unknown) {
                    execLogs.push(`Failed to set provider via CLI: ${e instanceof Error ? e.message : String(e)}`);
                  }
                }
                if (targetApiKey) {
                  try {
                    execFileSync(
                      'docker',
                      ['exec', matchedContainerName, 'hermes', 'config', 'set', 'api_key', String(targetApiKey)],
                      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], env: getDockerExecEnv() }
                    );
                    execLogs.push(`Executed: docker exec ${matchedContainerName} hermes config set api_key [masked]`);
                  } catch (e: unknown) {
                    execLogs.push(`Failed to set API key via CLI: ${e instanceof Error ? e.message : String(e)}`);
                  }
                }
              } else if (agentId === 'zeroclaw') {
                try {
                  runDockerFileSync(
                    [
                      'exec',
                      '-i',
                      matchedContainerName,
                      'sh',
                      '-c',
                      'mkdir -p /root/.zeroclaw /home/zeroclaw /home/zeroclaw/.zeroclaw /etc/zeroclaw /workspace && cat > /home/zeroclaw/config.toml && cp /home/zeroclaw/config.toml /root/.zeroclaw/config.toml && cp /home/zeroclaw/config.toml /home/zeroclaw/.zeroclaw/config.toml && cp /home/zeroclaw/config.toml /etc/zeroclaw/config.toml && cp /home/zeroclaw/config.toml /workspace/zeroclaw.toml',
                    ],
                    {
                      input: runtimeZeroClawContent,
                      timeout: 4000,
                      stdio: ['pipe', 'pipe', 'ignore'],
                      env: getDockerExecEnv(),
                    }
                  );
                  execLogs.push(`Wrote config.toml configuration to container ${matchedContainerName}`);
                } catch (e: unknown) {
                  execLogs.push(`Container file write warning: ${e instanceof Error ? e.message : String(e)}`);
                }
              } else if (agentId === 'openclaw') {
                try {
                  const resolvedOpenClawNative =
                    runtimeOpenClawContent ||
                    deps.resolveOpenClawRuntimeContentServer(nativeContent, runtimeSecretOverrides, discordInput);
                  runDockerFileSync(
                    [
                      'exec',
                      '-i',
                      matchedContainerName,
                      'sh',
                      '-c',
                      'mkdir -p /home/openclaw/.openclaw && cat > /home/openclaw/.openclaw/openclaw.json && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/.openclaw/config.json 2>/dev/null || true) && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/openclaw.json 2>/dev/null || true) && (mkdir -p /root/.openclaw /etc/openclaw /workspace 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/config.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/openclaw.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /etc/openclaw/config.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /workspace/openclaw.json 2>/dev/null || true)',
                    ],
                    {
                      input: resolvedOpenClawNative,
                      timeout: 4000,
                      stdio: ['pipe', 'pipe', 'ignore'],
                      env: getDockerExecEnv(),
                    }
                  );
                  execLogs.push(`Wrote openclaw.json configuration to container ${matchedContainerName}`);
                } catch (e: unknown) {
                  execLogs.push(`Container file write warning: ${e instanceof Error ? e.message : String(e)}`);
                }
              } else if (agentId === 'picoclaw') {
                try {
                  const resolvedPicoNative =
                    runtimePicoContent || resolveRuntimeConfigSecrets(nativeContent, agentId, runtimeSecretOverrides);
                  runDockerFileSync(
                    [
                      'exec',
                      '-i',
                      matchedContainerName,
                      'sh',
                      '-c',
                      'mkdir -p /root/.picoclaw /home/picoclaw/.picoclaw /home/sipeed/.picoclaw /etc/picoclaw /workspace && cat > /root/.picoclaw/config.json && cp /root/.picoclaw/config.json /home/picoclaw/.picoclaw/config.json && cp /root/.picoclaw/config.json /home/sipeed/.picoclaw/config.json && cp /root/.picoclaw/config.json /etc/picoclaw/config.json && cp /root/.picoclaw/config.json /workspace/picoclaw.json',
                    ],
                    {
                      input: resolvedPicoNative,
                      timeout: 4000,
                      stdio: ['pipe', 'pipe', 'ignore'],
                      env: getDockerExecEnv(),
                    }
                  );
                  execLogs.push(`Wrote picoclaw.json configuration to container ${matchedContainerName}`);
                } catch (e: unknown) {
                  execLogs.push(`Container file write warning: ${e instanceof Error ? e.message : String(e)}`);
                }
              }

              if (shouldRestart) {
                try {
                  runDockerFileSync(['restart', '-t', '5', matchedContainerName], {
                    timeout: 15000,
                    stdio: ['ignore', 'pipe', 'pipe'],
                    env: getDockerExecEnv(),
                  });
                  execLogs.push(`Executed: docker restart -t 5 ${matchedContainerName}`);
                  containerRestarted = true;
                } catch (e: unknown) {
                  const err = e as { stderr?: { toString?: () => string }; message?: string };
                  execLogs.push(`Failed to restart container ${matchedContainerName}: ${err.stderr?.toString?.() || err.message || String(e)}`);
                }
              }
              break;
            } else {
              execLogs.push(
                `Container ${matchedContainerName} exists on host system in stopped/offline state; configuration saved to disk (/data/clawdock/${nativeFileName}).`
              );
              if (agentId === 'openclaw') {
                const tmpOcFile = `/tmp/openclaw_cfg_${process.pid}.json`;
                try {
                  const resolvedOpenClawNative =
                    runtimeOpenClawContent ||
                    deps.resolveOpenClawRuntimeContentServer(nativeContent, runtimeSecretOverrides, discordInput);
                  fs.writeFileSync(tmpOcFile, resolvedOpenClawNative, 'utf8');
                  for (const dest of [
                    '/home/openclaw/.openclaw/openclaw.json',
                    '/home/openclaw/.openclaw/config.json',
                    '/home/openclaw/openclaw.json',
                    '/root/.openclaw/openclaw.json',
                    '/root/.openclaw/config.json',
                  ]) {
                    try {
                      if (!isSafeContainerRef(matchedContainerName) || !isSafeContainerPath(dest)) continue;
                      runDockerFileSync(['cp', tmpOcFile, `${matchedContainerName}:${dest}`], {
                        timeout: 2500,
                        stdio: ['ignore', 'pipe', 'ignore'],
                        env: getDockerExecEnv(),
                      });
                    } catch {}
                  }
                  execLogs.push(`Copied openclaw.json into stopped container ${matchedContainerName}`);
                } catch {
                } finally {
                  try {
                    if (fs.existsSync(tmpOcFile)) fs.unlinkSync(tmpOcFile);
                  } catch {}
                }
              } else if (agentId === 'picoclaw') {
                const tmpPicoFile = `/tmp/picoclaw_cfg_${process.pid}.json`;
                try {
                  const resolvedPicoNative =
                    runtimePicoContent || resolveRuntimeConfigSecrets(nativeContent, agentId, runtimeSecretOverrides);
                  fs.writeFileSync(tmpPicoFile, resolvedPicoNative, 'utf8');
                  for (const dest of [
                    '/home/picoclaw/.picoclaw/config.json',
                    '/home/picoclaw/config.json',
                    '/home/sipeed/.picoclaw/config.json',
                    '/root/.picoclaw/config.json',
                    '/etc/picoclaw/config.json',
                  ]) {
                    try {
                      if (!isSafeContainerRef(matchedContainerName) || !isSafeContainerPath(dest)) continue;
                      runDockerFileSync(['cp', tmpPicoFile, `${matchedContainerName}:${dest}`], {
                        timeout: 2500,
                        stdio: ['ignore', 'pipe', 'ignore'],
                        env: getDockerExecEnv(),
                      });
                    } catch {}
                  }
                  execLogs.push(`Copied picoclaw config.json into stopped container ${matchedContainerName}`);
                } catch {
                } finally {
                  try {
                    if (fs.existsSync(tmpPicoFile)) fs.unlinkSync(tmpPicoFile);
                  } catch {}
                }
              }
              if (shouldRestart && isSafeContainerRef(matchedContainerName)) {
                try {
                  runDockerFileSync(['start', matchedContainerName], {
                    timeout: 15000,
                    stdio: ['ignore', 'pipe', 'pipe'],
                    env: getDockerExecEnv(),
                  });
                  execLogs.push(`Executed: docker start ${matchedContainerName}`);
                  containerRestarted = true;
                } catch (e: unknown) {
                  const err = e as { stderr?: { toString?: () => string }; message?: string };
                  execLogs.push(`Container start failed for ${matchedContainerName}: ${err.stderr?.toString?.() || err.message || String(e)}`);
                }
              }
              break;
            }
          } catch (e: unknown) {
            execLogs.push(`Error evaluating container ${cName}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }

        if (shouldRestart && !matchedContainerName) {
          execLogs.push(
            `No matching container found on Docker socket for ${agentId} (checked: ${candidateContainers.join(', ')})`
          );
        }
      }

      if (agentStates[agentId]) {
        if (matchedContainerName) agentStates[agentId].containerName = matchedContainerName;
        if (matchedContainerId) agentStates[agentId].containerId = matchedContainerId;
        if (shouldRestart && (containerRestarted || !hasDockerSocket)) {
          agentStates[agentId].status = 'restarting';
          agentStates[agentId].logs.push(`[Docker Engine] Config saved to ${absPath}. ${execLogs.join(' | ')}`);
          setTimeout(() => {
            if (agentStates[agentId]) {
              agentStates[agentId].status = 'running';
              agentStates[agentId].logs.push(
                `[Docker Engine] Container ${matchedContainerName || agentId} successfully restarted with model=${targetModel || 'default'} provider=${targetProvider || 'default'}.`
              );
              deps.savePersistentState();
            }
          }, 1500);
        } else {
          agentStates[agentId].logs.push(`[Docker Engine] Config saved to ${absPath}. ${execLogs.join(' | ')}`);
        }
      }
      deps.savePersistentState();

      const effectiveRestarted = shouldRestart && (containerRestarted || !hasDockerSocket);

      return res.json({
        success: true,
        agentId,
        filePath: `data/clawdock/${nativeFileName}`,
        nativeContent,
        restarted: effectiveRestarted,
        containerRestarted,
        containerName: matchedContainerName || undefined,
        containerId: matchedContainerId || agentStates[agentId]?.containerId || undefined,
        simulated: !hasDockerSocket,
        sanitizedFields: preSaveSanitizedFields,
        execLogs,
        message: !shouldRestart
          ? `Configuration saved to ${nativeFileName} without container restart.`
          : containerRestarted
            ? `Configuration saved to ${nativeFileName}, model set to ${targetModel || 'default'}, and container ${matchedContainerName || agentId} successfully restarted.`
            : hasDockerSocket
              ? `Configuration saved to ${nativeFileName}, but container ${agentId} could not be restarted (${execLogs[execLogs.length - 1] || 'no matching container'}).`
              : `Configuration saved to ${nativeFileName} (Docker control socket not mounted; restart skipped).`,
      });
    } catch (err: unknown) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to save configuration',
        execLogs,
      });
    }
  };

  const sanitizePicoClawRuntimeFilesBeforeStartServer = (): void => {
    const agentStates = deps.getAgentStates();
    try {
      deps.configMigrator.runMigrations([
        path.join(process.cwd(), 'data', 'clawdock'),
        '/data/clawdock',
        '/home/picoclaw/.picoclaw',
        '/home/picoclaw',
        '/opt/bots/home/picoclaw/.picoclaw',
        '/opt/bots/home/picoclaw',
        '/home/sipeed/.picoclaw',
        '/root/.picoclaw',
      ]);
    } catch {}

    if (!hasDockerControlChannel()) return;
    const candidateContainers = Array.from(
      new Set(
        [
          agentStates['picoclaw']?.containerName,
          agentStates['picoclaw']?.containerId && !String(agentStates['picoclaw']?.containerId).startsWith('c_')
            ? agentStates['picoclaw']?.containerId
            : '',
          ...(AGENT_CONTAINER_MAPPING['picoclaw'] || ['picoclaw-launcher', 'picoclaw-edge', 'picoclaw']),
        ].filter((v): v is string => Boolean(v && v.trim()))
      )
    );

    const containerCfgPaths = [
      '/home/picoclaw/.picoclaw/config.json',
      '/home/sipeed/.picoclaw/config.json',
      '/root/.picoclaw/config.json',
    ];
    const tmpProbe = `/tmp/picoclaw_prestart_${process.pid}.json`;
    for (const cName of candidateContainers) {
      let inspectedAny = false;
      for (const cPath of containerCfgPaths) {
        if (!isSafeContainerRef(cName) || !isSafeContainerPath(cPath)) continue;
        try {
          runDockerFileSync(['cp', `${cName}:${cPath}`, tmpProbe], {
            timeout: 2500,
            stdio: ['ignore', 'pipe', 'ignore'],
            env: getDockerExecEnv(),
          });
          inspectedAny = true;
          const raw = fs.readFileSync(tmpProbe, 'utf8');
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const { sanitized, removedUnknownFields } = sanitizePicoClawNativeObjectServer(parsed);
            if (removedUnknownFields.length > 0 || typeof parsed.version !== 'number') {
              fs.writeFileSync(tmpProbe, JSON.stringify(sanitized, null, 2), 'utf8');
              runDockerFileSync(['cp', tmpProbe, `${cName}:${cPath}`], {
                timeout: 2500,
                stdio: ['ignore', 'pipe', 'ignore'],
                env: getDockerExecEnv(),
              });
            }
          }
        } catch {
        } finally {
          try {
            if (fs.existsSync(tmpProbe)) fs.unlinkSync(tmpProbe);
          } catch {}
        }
      }
      if (inspectedAny) break;
    }
  };

  return {
    handleSaveAgentConfig,
    sanitizePicoClawRuntimeFilesBeforeStartServer,
  };
}
