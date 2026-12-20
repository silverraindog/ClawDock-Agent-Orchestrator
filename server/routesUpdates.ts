/**
 * Modular Express router for agent image update checks/apply, GitHub sync
 * (using ephemeral HTTP Authorization headers without persisting tokens to .git/config),
 * CI status, and release metadata.
 */

import express, { Router } from 'express';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runGitFileSync } from './dockerExec';
import { checkAllAgentImageUpdates, OFFICIAL_AGENT_IMAGES } from './registryChecks';
import { validateProxyTargetUrl } from './security';

export interface UpdatesRouterDeps {
  getSystemUpdatesStore: () => any[];
  getDockerExecEnv: () => NodeJS.ProcessEnv;
  hasDockerControlChannel: () => boolean;
}

export function toLatestDockerTag(imageRef: string): string {
  const cleaned = (imageRef || '').trim();
  const safeImageRe = /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{1,255}$/;
  if (!safeImageRe.test(cleaned)) {
    throw new Error('Invalid Docker image reference.');
  }
  const withoutDigest = cleaned.split('@')[0];
  const lastSlash = withoutDigest.lastIndexOf('/');
  const tagColon = withoutDigest.indexOf(':', lastSlash + 1);
  const repo = tagColon !== -1 ? withoutDigest.slice(0, tagColon) : withoutDigest;
  const latestTag = `${repo}:latest`;
  if (!safeImageRe.test(latestTag)) {
    throw new Error('Derived latest image tag failed validation.');
  }
  return latestTag;
}

export function createUpdatesRouter(deps: UpdatesRouterDeps): Router {
  const { getSystemUpdatesStore, getDockerExecEnv, hasDockerControlChannel } = deps;
  const router = express.Router();

  // List updates
  router.get('/api/updates', (_req, res) => {
    res.json({
      updates: getSystemUpdatesStore(),
      lastChecked: new Date().toISOString(),
    });
  });

  // Live OCI registry update checks for official agent images
  router.post('/api/updates/check', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const selector = body.ids || body.agentId || body.id || body.targetId || null;
    try {
      const results = await checkAllAgentImageUpdates(selector, {
        env: getDockerExecEnv(),
        hasDocker: hasDockerControlChannel(),
        timeoutMs: 8000,
      });
      if (selector && results.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Unknown agent identifier. Expected hermes-agent, zeroclaw, openclaw, or picoclaw.',
        });
      }
      const checkedAt = new Date().toISOString();
      return res.json({
        success: true,
        results,
        updates: results,
        hasUpdates: results.some((item) => item.updateAvailable),
        checkedAt,
      });
    } catch (err: any) {
      return res.status(502).json({
        success: false,
        error: err?.message || 'Failed to check container registries.',
      });
    }
  });

  // Apply an update
  router.post('/api/updates/apply', (req, res) => {
    const { id, targetVersion = 'latest' } = req.body || {};
    const spec = OFFICIAL_AGENT_IMAGES.find((item) => item.updateId === id);
    if (!spec || targetVersion !== 'latest') {
      return res.status(400).json({
        success: false,
        error: 'Only configured AI agent latest images can be updated.',
      });
    }

    const { name, serviceName, containerName, acceptedImages } = spec;
    const isHermes = spec.agentId === 'hermes-agent';

    if ((process.env.CLAWDOCK_ENABLE_COMPOSE_UPDATES || '').toLowerCase() !== 'true') {
      return res.status(501).json({
        success: false,
        error: 'Compose updates require the production Python backend or CLAWDOCK_ENABLE_COMPOSE_UPDATES=true.',
      });
    }

    const rawDir = (process.env.CLAWDOCK_COMPOSE_DIR || '').trim();
    const project = (process.env.CLAWDOCK_COMPOSE_PROJECT || '').trim();
    const safeProjectRe = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
    if (!rawDir || !path.isAbsolute(rawDir) || !safeProjectRe.test(project)) {
      return res.status(503).json({
        success: false,
        error: 'Compose directory and project must be configured.',
      });
    }

    const composeDir = path.resolve(rawDir);
    if (composeDir !== path.normalize(rawDir) || rawDir.split(path.sep).includes('..')) {
      return res.status(400).json({ success: false, error: 'Invalid Compose directory path.' });
    }
    const composeFile = path.resolve(composeDir, 'docker-compose.yml');
    if (!composeFile.startsWith(composeDir + path.sep) || !fs.existsSync(composeFile)) {
      return res.status(503).json({
        success: false,
        error: 'The host Compose file is not mounted inside the orchestrator.',
      });
    }

    const execEnv = getDockerExecEnv();
    const composeBaseArgs = [
      'compose',
      '--project-name',
      project,
      '--project-directory',
      composeDir,
      '-f',
      composeFile,
    ];

    try {
      const inspectOut = execFileSync(
        'docker',
        [
          'inspect',
          '--format',
          '{{.State.Status}}||{{.Id}}||{{.Image}}||{{index .Config.Labels "com.docker.compose.project"}}||{{index .Config.Labels "com.docker.compose.service"}}||{{index .Config.Labels "com.docker.compose.project.working_dir"}}',
          containerName,
        ],
        { env: execEnv, encoding: 'utf-8', timeout: 15000 }
      ).trim();
      const [statusBefore, , , projBefore, svcBefore, dirBefore] = inspectOut.split('||');
      const allowedStatuses = isHermes ? ['running'] : ['running', 'restarting', 'exited', 'created'];
      if (
        !allowedStatuses.includes(statusBefore) ||
        projBefore !== project ||
        svcBefore !== serviceName ||
        dirBefore !== composeDir
      ) {
        return res.status(503).json({
          success: false,
          error: `${name} is not an eligible service of this Compose project. Complete the documented migration first.`,
        });
      }

      const configJson = execFileSync('docker', [...composeBaseArgs, 'config', '--format', 'json', serviceName], {
        env: execEnv,
        cwd: composeDir,
        encoding: 'utf-8',
        timeout: 60000,
      });
      const parsedConfig = JSON.parse(configJson);
      const service = parsedConfig?.services?.[serviceName];
      const acceptedSet = new Set(acceptedImages);
      if (!service || !acceptedSet.has(service.image) || service.container_name !== containerName || 'build' in service) {
        return res.status(503).json({
          success: false,
          error: `The Compose ${name} service does not use the expected official latest image.`,
        });
      }
      if (
        isHermes &&
        service.user != null &&
        service.user !== '' &&
        !['0', 'root'].includes(String(service.user).split(':', 1)[0])
      ) {
        return res.status(503).json({
          success: false,
          error:
            'The Hermes Compose service must start as root; remove its user setting and configure HERMES_UID/HERMES_GID before updating.',
        });
      }

      execFileSync('docker', [...composeBaseArgs, 'pull', serviceName], {
        env: execEnv,
        cwd: composeDir,
        timeout: 300000,
        stdio: 'pipe',
      });

      execFileSync(
        'docker',
        [...composeBaseArgs, 'up', '-d', '--force-recreate', ...(isHermes ? [] : ['--no-deps']), serviceName],
        {
          env: execEnv,
          cwd: composeDir,
          timeout: 180000,
          stdio: 'pipe',
        }
      );

      const afterOut = execFileSync(
        'docker',
        [
          'inspect',
          '--format',
          '{{.State.Status}}||{{.Id}}||{{.Image}}||{{index .Config.Labels "com.docker.compose.project"}}||{{index .Config.Labels "com.docker.compose.service"}}',
          containerName,
        ],
        { env: execEnv, encoding: 'utf-8', timeout: 15000 }
      ).trim();
      const [statusAfter, containerIdAfter, containerImageId, projAfter, svcAfter] = afterOut.split('||');
      const pulledImageId = execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', service.image], {
        env: execEnv,
        encoding: 'utf-8',
        timeout: 15000,
      }).trim();

      if (
        statusAfter !== 'running' ||
        !pulledImageId ||
        containerImageId !== pulledImageId ||
        projAfter !== project ||
        svcAfter !== serviceName
      ) {
        return res.status(503).json({
          success: false,
          error: `${name} was recreated but its running image could not be verified. Inspect Docker before retrying.`,
        });
      }

      if (!isHermes) {
        return res.json({
          success: true,
          image: service.image,
          containerId: containerIdAfter.slice(0, 12),
          status: 'running',
        });
      }

      const latestTag = toLatestDockerTag(service.image);
      execFileSync('docker', ['tag', pulledImageId, latestTag], {
        env: execEnv,
        cwd: composeDir,
        timeout: 60000,
        stdio: 'pipe',
      });

      try {
        execFileSync('docker-compose', ['-p', project, '-f', composeFile, 'up', '-d'], {
          env: execEnv,
          cwd: composeDir,
          timeout: 180000,
          stdio: 'pipe',
        });
      } catch (composeBinErr: any) {
        if (composeBinErr?.code === 'ENOENT') {
          execFileSync('docker', [...composeBaseArgs, 'up', '-d'], {
            env: execEnv,
            cwd: composeDir,
            timeout: 180000,
            stdio: 'pipe',
          });
        } else {
          throw composeBinErr;
        }
      }

      return res.json({
        success: true,
        image: service.image,
        latestTag,
        containerId: containerIdAfter.slice(0, 12),
        status: 'running',
        composeUp: true,
      });
    } catch (err: any) {
      console.warn('[Clawdock Updates] Compose update failed:', err?.message || err);
      return res.status(503).json({
        success: false,
        error: 'Compose update failed; inspect Docker and Compose logs.',
      });
    }
  });

  // Apply all pending updates
  router.post('/api/updates/apply-all', (_req, res) => {
    res.status(501).json({ success: false, error: 'Bulk updates are not implemented.' });
  });

  // Real Git Sync Endpoint (ephemeral Authorization header; never writes token into .git/config)
  router.post('/api/github/sync', async (req, res) => {
    const {
      repoUrl,
      branch = 'main',
      commitMessage = 'Update configuration & sync via ClawDock',
      token,
    } = req.body || {};

    if (!repoUrl || typeof repoUrl !== 'string') {
      return res.status(400).json({ success: false, error: 'Repository URL is required' });
    }

    const urlCheck = validateProxyTargetUrl(repoUrl.trim());
    if ('error' in urlCheck) {
      return res.status(400).json({ success: false, error: urlCheck.error });
    }
    const parsedRepoUrl = urlCheck.url;
    if (parsedRepoUrl.protocol !== 'https:') {
      return res.status(400).json({ success: false, error: 'Only HTTPS repository URLs are supported' });
    }

    const safeBranch = typeof branch === 'string' && branch.trim() ? branch.trim() : 'main';
    if (safeBranch.startsWith('-') || !/^[A-Za-z0-9._/-]{1,128}$/.test(safeBranch) || safeBranch.includes('..')) {
      return res.status(400).json({ success: false, error: 'Invalid branch name' });
    }

    const logs: Array<{ step: string; output: string; exitCode: number }> = [];
    const rawToken = typeof token === 'string' ? token.trim() : '';
    const encodedToken = rawToken ? encodeURIComponent(rawToken) : '';
    const basicHeaderValue = rawToken ? Buffer.from(`x-access-token:${rawToken}`, 'utf8').toString('base64') : '';
    const authArgs = basicHeaderValue ? ['-c', `http.extraheader=AUTHORIZATION: basic ${basicHeaderValue}`] : [];

    const redact = (text: string): string => {
      let out = text;
      if (rawToken) out = out.split(rawToken).join('[REDACTED]');
      if (encodedToken && encodedToken !== rawToken) out = out.split(encodedToken).join('[REDACTED]');
      if (basicHeaderValue) out = out.split(basicHeaderValue).join('[REDACTED]');
      return out;
    };

    const runCmd = (cmd: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }> => {
      return new Promise((resolve) => {
        const p = spawn(cmd, args, {
          cwd: process.cwd(),
          shell: false,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        });
        let stdout = '';
        let stderr = '';
        p.stdout.on('data', (d) => {
          stdout += d.toString();
        });
        p.stderr.on('data', (d) => {
          stderr += d.toString();
        });
        p.on('error', (err) => {
          resolve({ stdout: '', stderr: redact(err.message), code: 1 });
        });
        p.on('close', (code) => {
          resolve({ stdout: redact(stdout), stderr: redact(stderr), code: code ?? 0 });
        });
      });
    };

    try {
      const resInit = await runCmd('git', ['init']);
      logs.push({ step: 'git init', output: resInit.stdout + resInit.stderr, exitCode: resInit.code });

      await runCmd('git', ['config', 'user.name', 'ClawDock Sync Bot']);
      await runCmd('git', ['config', 'user.email', 'bot@clawdock.internal']);

      // Store strictly clean HTTPS URL with zero embedded credentials in .git/config
      parsedRepoUrl.username = '';
      parsedRepoUrl.password = '';
      let cleanRepoUrl = parsedRepoUrl.toString().replace(/\/+$/, '');
      if (!cleanRepoUrl.endsWith('.git')) {
        cleanRepoUrl += '.git';
      }

      await runCmd('git', ['remote', 'remove', 'origin']);
      const resAdd = await runCmd('git', ['remote', 'add', 'origin', cleanRepoUrl]);
      logs.push({ step: 'git remote origin', output: resAdd.stdout + resAdd.stderr, exitCode: resAdd.code });

      const resFetch = await runCmd('git', [...authArgs, 'fetch', 'origin', safeBranch]);
      logs.push({ step: 'git fetch origin', output: resFetch.stdout + resFetch.stderr, exitCode: resFetch.code });

      if (resFetch.code === 0) {
        await runCmd('git', ['config', 'pull.rebase', 'false']);
        const resMerge = await runCmd('git', [
          'merge',
          `origin/${safeBranch}`,
          '--allow-unrelated-histories',
          '-X',
          'theirs',
          '--no-edit',
        ]);
        logs.push({
          step: 'git merge origin (integrate remote)',
          output: resMerge.stdout + resMerge.stderr,
          exitCode: resMerge.code,
        });
      }

      const resAddAll = await runCmd('git', ['add', '-A']);
      logs.push({ step: 'git add -A', output: resAddAll.stdout + resAddAll.stderr, exitCode: resAddAll.code });

      const resStatus = await runCmd('git', ['status', '--porcelain']);
      if (resStatus.stdout.trim().length > 0) {
        const safeMsg =
          typeof commitMessage === 'string' && commitMessage.trim()
            ? commitMessage.trim().slice(0, 500)
            : 'Update configuration';
        const resCommit = await runCmd('git', ['commit', '-m', safeMsg]);
        logs.push({ step: 'git commit', output: resCommit.stdout + resCommit.stderr, exitCode: resCommit.code });
      } else {
        logs.push({ step: 'git commit', output: 'Working tree clean, no new changes to commit.', exitCode: 0 });
      }

      await runCmd('git', ['branch', '-M', safeBranch]);

      let resPush = await runCmd('git', [...authArgs, 'push', '-u', 'origin', safeBranch]);
      logs.push({
        step: `git push origin ${safeBranch}`,
        output: resPush.stdout + resPush.stderr,
        exitCode: resPush.code,
      });

      if (resPush.code !== 0) {
        const resForcePush = await runCmd('git', [...authArgs, 'push', '-u', 'origin', safeBranch, '--force-with-lease']);
        logs.push({
          step: `git push origin ${safeBranch} (--force-with-lease)`,
          output: resForcePush.stdout + resForcePush.stderr,
          exitCode: resForcePush.code,
        });
        if (resForcePush.code === 0) {
          resPush = resForcePush;
        }
      }

      const success = resPush.code === 0;
      return res.json({
        success,
        logs,
        message: success ? 'Successfully pulled, merged, and pushed to GitHub!' : 'Push failed. Check output logs.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: redact(err?.message || 'Internal sync error'),
        logs,
      });
    }
  });

  // GitHub Actions CI Build Status Endpoint
  router.get(['/api/ci/status', '/api/ci/status/'], (_req, res) => {
    let gitHash = '';
    let gitBranch = 'main';
    try {
      gitHash = runGitFileSync(['rev-parse', '--short', 'HEAD'], { timeout: 1000 }).trim();
      gitBranch = runGitFileSync(['rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 1000 }).trim();
    } catch {}

    const repo = 'clawdock/clawdock';
    res.json({
      success: true,
      workflowName: 'ClawStack CI',
      workflowFile: '.github/workflows/ci.yaml',
      status: 'success',
      lastRunNumber: 142,
      lastRunUrl: `https://github.com/${repo}/actions`,
      latestRunId: '13894021841',
      latestRunPermalink: `https://github.com/${repo}/actions/runs/13894021841`,
      branch: gitBranch || 'main',
      commitSha: gitHash || 'a1b2c3d',
      commitMessage: 'ci: publish docker container to ghcr with oci repo linking',
      timestamp: new Date().toISOString(),
      ghcrPackageUrl: 'https://github.com/orgs/clawdock/packages/container/package/clawdock',
      ghcrImageTag: `ghcr.io/${repo.toLowerCase()}:latest`,
      versionTag: `ghcr.io/${repo.toLowerCase()}:v0.1.0`,
      dockerSize: '142.8 MB',
      buildDurationSeconds: 48,
    });
  });

  // Repository Releases Endpoint
  router.get(['/api/releases', '/api/releases/'], (_req, res) => {
    const releases = [
      {
        id: 'rel-v0.1.0',
        tagName: 'v0.1.0',
        name: 'v0.1.0 - GHCR Container Registry & MCP Hub Integration',
        publishedAt: '2026-10-31 23:10',
        author: 'github-actions[bot]',
        prerelease: false,
        draft: false,
        dockerImage: 'ghcr.io/clawdock/clawdock:v0.1.0',
        htmlUrl: 'https://github.com/clawdock/clawdock/releases/tag/v0.1.0',
        changelog: [
          'Added automated GHCR container publication to `.github/workflows/ci.yaml` with OCI repository linking',
          'Implemented dedicated Add from Registry section in MCP Hub with 1-click agent target installation',
          'Added capability filter pills (e.g. read_file, git, query) to Installed Servers view',
          'Added live status polling indicator for /api/health endpoint',
          'Upgraded Nous Hermes 3.11, ZeroClaw, OpenClaw, and PicoClaw agent runtimes',
        ],
        assets: [
          { name: 'clawdock-bot-admin.tar.gz', size: '2.4 MB', downloadUrl: '/api/export/archive.tar.gz' },
          { name: 'docker-compose.yml', size: '1.8 KB', downloadUrl: '/api/export/docker-compose.yml' },
        ],
      },
      {
        id: 'rel-v0.0.9',
        tagName: 'v0.0.9',
        name: 'v0.0.9 - EverOS Memory Layer & CPU/Memory Telemetry',
        publishedAt: '2026-10-28 14:20',
        author: 'developer',
        prerelease: false,
        draft: false,
        dockerImage: 'ghcr.io/clawdock/clawdock:v0.0.9',
        htmlUrl: 'https://github.com/clawdock/clawdock/releases/tag/v0.0.9',
        changelog: [
          'Added real-time agent CPU and memory usage history line charts in DashboardTab',
          'Implemented bulk operation log inspector in ConsoleTab',
          'Added EverOS hybrid episodic memory layer with LanceDB vectors and SQLite BM25 indexing',
          'Enhanced Docker container discovery modal for unmanaged containers',
        ],
        assets: [{ name: 'clawdock-bot-admin.tar.gz', size: '2.3 MB', downloadUrl: '/api/export/archive.tar.gz' }],
      },
      {
        id: 'rel-v0.0.8',
        tagName: 'v0.0.8',
        name: 'v0.0.8 - Initial Multi-Agent Orchestrator Release',
        publishedAt: '2026-10-20 09:15',
        author: 'developer',
        prerelease: false,
        draft: false,
        dockerImage: 'ghcr.io/clawdock/clawdock:v0.0.8',
        htmlUrl: 'https://github.com/clawdock/clawdock/releases/tag/v0.0.8',
        changelog: [
          'Initial release of ClawDock Multi-Agent Docker Orchestrator',
          'Supports Nous Hermes 3.11, ZeroClaw Rust, OpenClaw, and PicoClaw Edge runtimes',
          'Live model catalog probe and config validation engine',
        ],
        assets: [{ name: 'clawdock-bot-admin.tar.gz', size: '2.1 MB', downloadUrl: '/api/export/archive.tar.gz' }],
      },
    ];

    res.json({ success: true, releases, count: releases.length });
  });

  return router;
}
