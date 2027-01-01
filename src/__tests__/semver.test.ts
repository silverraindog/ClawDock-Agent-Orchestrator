import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  bumpSemver,
  compareSemver,
  determineReleaseBumpFromCommits,
  diffSemver,
  formatSemver,
  isDockerSafeSemver,
  isPrerelease,
  isValidSemver,
  normalizeSemver,
  parseSemver,
  sortSemver,
  toSemverMetadata,
} from '../utils/semver';
import {
  SAFE_SKILL_VERSION_RE,
  compareSemver as compareSkillSemver,
} from '../data/agentDefaultSkills';

const CLI_PATH = path.resolve(process.cwd(), 'scripts', 'semver.mjs');
const CI_PATH = path.resolve(process.cwd(), '.github', 'workflows', 'ci.yml');

const OFFICIAL_PRECEDENCE_CHAIN = [
  '1.0.0-alpha',
  '1.0.0-alpha.1',
  '1.0.0-alpha.beta',
  '1.0.0-beta',
  '1.0.0-beta.2',
  '1.0.0-beta.11',
  '1.0.0-rc.1',
  '1.0.0',
];

describe('Semantic Versioning 2.0.0 utilities', () => {
  it('validates and parses official SemVer 2.0.0 strings accurately', () => {
    const valid = [
      '0.0.4',
      '1.2.3',
      '10.20.30',
      '1.1.2-prerelease+meta',
      '1.1.2+meta',
      '1.1.2+meta-valid',
      '1.0.0-alpha',
      '1.0.0-beta',
      '1.0.0-alpha.beta.1',
      '1.0.0-alpha.0valid',
      '1.0.0-alpha-a.b-c-somethinglong+build.1-aef.1-its-okay',
      '1.0.0-rc.1+build.123',
      '1.0.0-0.3.7',
      '1.0.0-x.7.z.92',
      '1.0.0-x-y-z.--',
      '2.0.0+build.001',
    ];
    for (const version of valid) {
      expect(isValidSemver(version, { allowLeadingV: false })).toBe(true);
      expect(isValidSemver(`v${version}`, { allowLeadingV: true })).toBe(true);
    }

    const invalid = [
      '',
      '1',
      '1.2',
      '1.2.3-0123',
      '1.2.3-0123.0123',
      '01.1.1',
      '1.02.3',
      '1.2.03',
      '1.2.3-',
      '1.2.3+',
      '1.2.3+invalid_',
      '1.2.3.4',
      'latest',
      'v1.2.3',
    ];
    for (const version of invalid) {
      expect(isValidSemver(version, { allowLeadingV: false })).toBe(false);
    }

    const parsed = parseSemver('v2.4.1-rc.2+sha.abc123');
    expect(parsed).toEqual({
      major: 2,
      minor: 4,
      patch: 1,
      prerelease: ['rc', '2'],
      build: ['sha', 'abc123'],
      version: '2.4.1-rc.2+sha.abc123',
      raw: 'v2.4.1-rc.2+sha.abc123',
    });
    expect(formatSemver(parsed!, { includeV: true, includeBuild: false })).toBe('v2.4.1-rc.2');
    expect(isPrerelease('2.4.1-rc.2')).toBe(true);
    expect(isPrerelease('2.4.1')).toBe(false);
    expect(isDockerSafeSemver('2.4.1-rc.2')).toBe(true);
    expect(isDockerSafeSemver('2.4.1+build.1')).toBe(false);
    expect(normalizeSemver('v0.1.144')).toBe('0.1.144');
    expect(normalizeSemver('01.2.3', '1.0.0')).toBe('1.0.0');
  });

  it('orders versions strictly according to SemVer 2.0.0 Section 11 precedence', () => {
    for (let i = 0; i < OFFICIAL_PRECEDENCE_CHAIN.length; i += 1) {
      for (let j = 0; j < OFFICIAL_PRECEDENCE_CHAIN.length; j += 1) {
        const expected = i < j ? -1 : i > j ? 1 : 0;
        expect(compareSemver(OFFICIAL_PRECEDENCE_CHAIN[i], OFFICIAL_PRECEDENCE_CHAIN[j])).toBe(expected);
      }
    }

    // Numeric identifiers always have lower precedence than non-numeric (§11.4.3)
    expect(compareSemver('1.0.0-1', '1.0.0-alpha')).toBe(-1);
    // Build metadata MUST be ignored for precedence (§10 & §11.1)
    expect(compareSemver('1.0.0+20130313144700', '1.0.0+exp.sha.5114f85')).toBe(0);
    // Large numeric identifiers keep exact integer precedence
    expect(compareSemver('1.0.0-9007199254740993', '1.0.0-9007199254740992')).toBe(1);

    const shuffled = ['1.0.0', '1.0.0-beta.11', 'latest', '1.0.0-alpha', '1.0.0-beta.2', '1.0.0-rc.1'];
    expect(sortSemver(shuffled, 'desc')).toEqual([
      '1.0.0',
      '1.0.0-rc.1',
      '1.0.0-beta.11',
      '1.0.0-beta.2',
      '1.0.0-alpha',
      'latest',
    ]);

    // Skill helper re-exports use the same strict SemVer 2.0.0 comparator & regex
    expect(compareSkillSemver('1.2.0', '1.2.0-rc.1')).toBe(1);
    expect(SAFE_SKILL_VERSION_RE.test('v1.2.3-beta-1.0+meta')).toBe(true);
    expect(SAFE_SKILL_VERSION_RE.test('v01.2.3')).toBe(false);
  });

  it('computes diffs, bumps, and structured metadata correctly', () => {
    expect(diffSemver('v0.9.4', 'v1.2.0')).toBe('major');
    expect(diffSemver('1.1.0', '1.3.0')).toBe('minor');
    expect(diffSemver('1.1.0', '1.1.2')).toBe('patch');
    expect(diffSemver('1.2.0-rc.1', '1.2.0')).toBe('prerelease');
    expect(diffSemver('1.2.0+a', '1.2.0+b')).toBe('build');
    expect(diffSemver('1.2.0', '1.2.0')).toBeNull();

    expect(bumpSemver('0.1.144', 'patch')).toBe('0.1.145');
    expect(bumpSemver('0.1.144', 'minor')).toBe('0.2.0');
    expect(bumpSemver('0.1.144', 'major')).toBe('1.0.0');
    expect(bumpSemver('1.2.0-rc.1', 'minor')).toBe('1.2.0');
    expect(bumpSemver('1.2.3-rc.1', 'patch')).toBe('1.2.3');
    expect(bumpSemver('1.2.3', 'preminor', 'rc')).toBe('1.3.0-rc.0');
    expect(bumpSemver('1.3.0-rc.0', 'prerelease', 'rc')).toBe('1.3.0-rc.1');
    expect(bumpSemver('1.3.0-rc.1', 'prerelease', 'alpha')).toBe('1.3.1-alpha.0');
    expect(bumpSemver('1.2.3', 'patch', undefined, 'build.42')).toBe('1.2.4+build.42');
    expect(() => bumpSemver('not-semver', 'patch')).toThrow();
    expect(() => bumpSemver('1.2.3', 'prepatch', '01')).toThrow();

    expect(toSemverMetadata('v0.1.144')).toEqual({
      valid: true,
      major: 0,
      minor: 1,
      patch: 144,
      prerelease: [],
      build: [],
      version: '0.1.144',
      isPrerelease: false,
      spec: '2.0.0',
    });
  });

  it('derives Conventional Commit release bump levels', () => {
    expect(determineReleaseBumpFromCommits(['fix: handle timeout'])).toBe('patch');
    expect(determineReleaseBumpFromCommits(['chore: tidy comments', 'feat(ui): add filter'])).toBe('minor');
    expect(determineReleaseBumpFromCommits(['feat!: redesign api'])).toBe('major');
    expect(determineReleaseBumpFromCommits(['fix: adjust auth\n\nBREAKING CHANGE: drop token v1'])).toBe('major');
    expect(determineReleaseBumpFromCommits(['fix: change format\n\nBREAKING-CHANGE: rename key'])).toBe('major');
    expect(determineReleaseBumpFromCommits(['update readme'])).toBe('patch');
  });
});

describe('scripts/semver.mjs CLI & CI release workflow', () => {
  it('resolves patch, minor, major, and explicit prerelease bumps inside a git repo', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdock-semver-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: tmpDir, encoding: 'utf8' }).trim();
    const runCli = (...args: string[]) =>
      execFileSync(process.execPath, [CLI_PATH, ...args], {
        cwd: tmpDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();

    try {
      git('init', '-q');
      git('config', 'user.name', 'Test');
      git('config', 'user.email', 'test@example.com');
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.2.3' }));
      git('add', 'package.json');
      git('commit', '-qm', 'chore: init');
      git('tag', 'v1.2.3');

      fs.writeFileSync(path.join(tmpDir, 'a.txt'), '1');
      git('add', 'a.txt');
      git('commit', '-qm', 'fix: bug');
      expect(JSON.parse(runCli('resolve-release', '--docker-safe', '--version', '', '--release-type', 'auto'))).toMatchObject({
        highest: '1.2.3',
        version: '1.2.4',
        bump: 'patch',
        isPrerelease: false,
      });

      fs.writeFileSync(path.join(tmpDir, 'b.txt'), '2');
      git('add', 'b.txt');
      git('commit', '-qm', 'feat: new capability');
      expect(JSON.parse(runCli('resolve-release', '--docker-safe', '--version', '', '--release-type', 'auto'))).toMatchObject({
        version: '1.3.0',
        bump: 'minor',
      });

      fs.writeFileSync(path.join(tmpDir, 'c.txt'), '3');
      git('add', 'c.txt');
      git('commit', '-qm', 'feat!: breaking change');
      expect(JSON.parse(runCli('resolve-release', '--docker-safe', '--version', '', '--release-type', 'auto'))).toMatchObject({
        version: '2.0.0',
        bump: 'major',
      });

      expect(JSON.parse(runCli('resolve-release', '--docker-safe', '--version', 'v2.0.0-rc.1'))).toMatchObject({
        version: '2.0.0-rc.1',
        bump: 'explicit',
        isPrerelease: true,
      });

      expect(() => runCli('resolve-release', '--docker-safe', '--version', '1.2.3')).toThrow();
      expect(() => runCli('resolve-release', '--docker-safe', '--version', '1.2.4+meta')).toThrow();
      expect(() => runCli('resolve-release', '--docker-safe', '--version', '01.2.4')).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 15000);

  it('wires valid CI YAML using scripts/semver.mjs, tags all 7 service images, and keeps mounts clean', () => {
    const workflow = parseYaml(fs.readFileSync(CI_PATH, 'utf8'));
    const compose = parseYaml(fs.readFileSync(path.resolve(process.cwd(), 'docker-compose.yml'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
    const metaSteps: Array<Record<string, any>> = workflow.jobs['release-metadata'].steps;
    const versioning = metaSteps.find((step) => step.id === 'versioning');
    const releasePr = metaSteps.find((step) => step.id === 'release-pr');
    const mergePr = metaSteps.find((step) => step.name === 'Approve and Merge Release Metadata Pull Request');
    const releaseImagesJob: Record<string, any> = workflow.jobs['release-images'];
    const matrixEntries: Array<Record<string, any>> = releaseImagesJob.strategy.matrix.include;
    const imageSteps: Array<Record<string, any>> = releaseImagesJob.steps;
    const releaseSteps: Array<Record<string, any>> = workflow.jobs.release.steps;
    const promote = releaseSteps.find((step) => step.name === 'Promote Published Images to Latest');

    expect(versioning?.run).toContain('node scripts/semver.mjs resolve-release');
    expect(versioning?.run).toContain('IMAGE_PATTERNS=');
    expect(versioning?.run).toContain('git add package.json');
    expect(versioning?.run).not.toContain('[skip ci]');
    expect(releasePr).toBeDefined();
    expect(releasePr?.with?.title).toContain('chore: update release metadata to ');
    expect(releasePr?.with?.title).not.toContain('[skip ci]');
    expect(String(workflow.concurrency.group)).toContain('chore: update release metadata to ');
    expect(String(workflow.jobs['build-and-test'].if)).toContain('automation/release-version-');
    expect(String(workflow.jobs['build-and-test'].if)).toContain('chore: update release metadata to ');
    expect(String(workflow.jobs['release-guard'].if)).toContain('!contains(github.event.head_commit.message');
    expect(workflow.jobs['release-metadata'].needs).toEqual(['build-and-test', 'release-guard']);
    expect(mergePr).toBeDefined();
    expect(metaSteps.indexOf(releasePr!)).toBeLessThan(metaSteps.indexOf(mergePr!));
    expect(releaseImagesJob.needs).toBe('release-metadata');
    expect(releaseImagesJob.strategy['fail-fast']).toBe(false);
    expect(promote?.if).toContain("env.IS_PRERELEASE != 'true'");

    const metaStep = imageSteps.find((step) => step.id === 'meta');
    const pushStep = imageSteps.find((step) => step.uses === 'docker/build-push-action@v6');
    expect(metaStep?.with?.tags).toContain('type=raw,value=${{ env.NEW_VERSION }}');
    expect(pushStep?.with?.push).toBe(true);
    expect(pushStep?.with?.['cache-from']).toContain('scope=');

    const expectedServices: Array<[string, string, string, string]> = [
      ['clawdock-orchestrator', 'ghcr.io/silverraindog/clawdock-agent-orchestrator', './Dockerfile', 'orchestrator'],
      ['everos', 'ghcr.io/silverraindog/everos', './Dockerfile.evermind', 'everos'],
      ['everos-mcp', 'ghcr.io/silverraindog/everos-mcp', './docker/Dockerfile.everos-mcp', 'everos-mcp'],
      ['hermes', 'ghcr.io/silverraindog/clawdock-hermes-agent', './docker/Dockerfile.hermes', 'hermes'],
      ['zeroclaw', 'ghcr.io/silverraindog/clawdock-zeroclaw', './docker/Dockerfile.zeroclaw', 'zeroclaw'],
      ['openclaw', 'ghcr.io/silverraindog/clawdock-openclaw', './docker/Dockerfile.openclaw', 'openclaw'],
      ['picoclaw-launcher', 'ghcr.io/silverraindog/clawdock-picoclaw', './docker/Dockerfile.picoclaw', 'picoclaw'],
    ];

    for (const [serviceName, repo, dfFile, cacheScope] of expectedServices) {
      expect(compose.services[serviceName].image).toBe(`${repo}:${pkg.version}`);
      expect(compose.services[serviceName].build.dockerfile).toBe(dfFile.replace(/^\.\//, ''));
      const entry = matrixEntries.find((item) => item.dockerfile === dfFile);
      expect(entry).toBeDefined();
      expect(entry?.cache_scope).toBe(cacheScope);
    }

    expect(compose.services.everos.volumes).toEqual(['/opt/bots/home/everos/data:/data/everos']);
    expect(compose.services.hermes.volumes).toEqual([
      '/opt/bots/home/hermes-agent:/home/hermes-agent',
      '/opt/bots/home/hermes-agent:/opt/data',
    ]);
    expect(compose.services['clawdock-orchestrator'].depends_on['clawdock-socket-relay'].condition).toBe(
      'service_healthy',
    );
  });
});
