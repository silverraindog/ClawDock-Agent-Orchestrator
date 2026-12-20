#!/usr/bin/env node
/**
 * Zero-dependency Semantic Versioning 2.0.0 (https://semver.org/) CLI for CI/CD
 * release tagging and local automation.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SEMVER_CORE_SOURCE =
  '(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)' +
  '(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?' +
  '(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?';

export const SEMVER_REGEX = new RegExp(`^${SEMVER_CORE_SOURCE}$`);
export const SEMVER_WITH_V_REGEX = new RegExp(`^[vV]?${SEMVER_CORE_SOURCE}$`);

const NUMERIC_RE = /^(?:0|[1-9]\d*)$/;
const PRERELEASE_IDENT_RE = /^(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)$/;
const BUILD_IDENT_RE = /^[0-9a-zA-Z-]+$/;
const BREAKING_HEADER_RE = /^[a-z][a-z0-9-]*(?:\([^)]+\))?!:/i;
const BREAKING_FOOTER_RE = /^BREAKING[ -]CHANGE:\s+/;
const FEAT_HEADER_RE = /^feat(?:\([^)]+\))?:/i;
const ALLOWED_RELEASE_TYPES = new Set([
  'major',
  'minor',
  'patch',
  'premajor',
  'preminor',
  'prepatch',
  'prerelease',
]);

export function formatSemver(parsed, { includeV = false, includeBuild = true } = {}) {
  let out = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  if (parsed.prerelease.length > 0) out += `-${parsed.prerelease.join('.')}`;
  if (includeBuild && parsed.build.length > 0) out += `+${parsed.build.join('.')}`;
  return includeV ? `v${out}` : out;
}

export function parseSemver(value, { allowLeadingV = true } = {}) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = (allowLeadingV ? SEMVER_WITH_V_REGEX : SEMVER_REGEX).exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split('.') : [];
  const build = match[5] ? match[5].split('.') : [];
  return {
    major,
    minor,
    patch,
    prerelease,
    build,
    isPrerelease: prerelease.length > 0,
    version: formatSemver({ major, minor, patch, prerelease, build }),
  };
}

function compareIdent(a, b) {
  if (a === b) return 0;
  const aNum = NUMERIC_RE.test(a);
  const bNum = NUMERIC_RE.test(b);
  if (aNum && bNum) return BigInt(a) < BigInt(b) ? -1 : 1;
  if (aNum) return -1;
  if (bNum) return 1;
  return a < b ? -1 : 1;
}

export function compareSemver(a, b) {
  const pa = parseSemver(a, { allowLeadingV: true });
  const pb = parseSemver(b, { allowLeadingV: true });
  if (!pa) throw new Error(`Invalid SemVer 2.0.0 version: "${a}"`);
  if (!pb) throw new Error(`Invalid SemVer 2.0.0 version: "${b}"`);

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.min(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const cmp = compareIdent(pa.prerelease[i], pb.prerelease[i]);
    if (cmp !== 0) return cmp;
  }
  if (pa.prerelease.length === pb.prerelease.length) return 0;
  return pa.prerelease.length > pb.prerelease.length ? 1 : -1;
}

function parseIdentifiers(raw, pattern, label) {
  if (!raw) return [];
  const parts = String(raw).split('.');
  for (const part of parts) {
    if (!pattern.test(part)) {
      throw new Error(`Invalid SemVer ${label} identifier: "${part}"`);
    }
  }
  return parts;
}

export function bumpSemver(version, releaseType, preid = '', build = '') {
  if (!ALLOWED_RELEASE_TYPES.has(releaseType)) {
    throw new Error(`Unsupported release type: "${releaseType}"`);
  }
  const parsed = parseSemver(version, { allowLeadingV: true });
  if (!parsed) throw new Error(`Invalid SemVer 2.0.0 version: "${version}"`);

  const preParts = parseIdentifiers(preid, PRERELEASE_IDENT_RE, 'pre-release');
  const buildParts = parseIdentifiers(build, BUILD_IDENT_RE, 'build metadata');

  let { major, minor, patch } = parsed;
  let prerelease = [];

  switch (releaseType) {
    case 'major':
      if (minor !== 0 || patch !== 0 || !parsed.isPrerelease) major += 1;
      minor = 0;
      patch = 0;
      break;
    case 'minor':
      if (patch !== 0 || !parsed.isPrerelease) minor += 1;
      patch = 0;
      break;
    case 'patch':
      if (!parsed.isPrerelease) patch += 1;
      break;
    case 'premajor':
      major += 1;
      minor = 0;
      patch = 0;
      prerelease = [...preParts, '0'];
      break;
    case 'preminor':
      minor += 1;
      patch = 0;
      prerelease = [...preParts, '0'];
      break;
    case 'prepatch':
      patch += 1;
      prerelease = [...preParts, '0'];
      break;
    case 'prerelease':
      if (!parsed.isPrerelease) {
        patch += 1;
        prerelease = [...preParts, '0'];
      } else if (preParts.length > 0 && parsed.prerelease.slice(0, preParts.length).join('.') !== preParts.join('.')) {
        const candidate = formatSemver({ major, minor, patch, prerelease: [...preParts, '0'], build: [] });
        if (compareSemver(candidate, parsed.version) <= 0) {
          patch += 1;
        }
        prerelease = [...preParts, '0'];
      } else {
        const nextPre = [...parsed.prerelease];
        let incremented = false;
        for (let i = nextPre.length - 1; i >= 0; i -= 1) {
          if (NUMERIC_RE.test(nextPre[i])) {
            nextPre[i] = (BigInt(nextPre[i]) + 1n).toString();
            incremented = true;
            break;
          }
        }
        if (!incremented) nextPre.push('0');
        prerelease = nextPre;
      }
      break;
  }

  return formatSemver({ major, minor, patch, prerelease, build: buildParts });
}

export function determineReleaseBumpFromCommits(messages) {
  let bump = 'patch';
  for (const raw of messages) {
    const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
    const header = (lines[0] || '').trim();
    if (!header) continue;
    if (BREAKING_HEADER_RE.test(header) || lines.slice(1).some((line) => BREAKING_FOOTER_RE.test(line.trim()))) {
      return 'major';
    }
    if (FEAT_HEADER_RE.test(header)) {
      bump = 'minor';
    }
  }
  return bump;
}

export function findHighestVersion(candidates, { includePrerelease = true } = {}) {
  const valid = candidates
    .map((raw) => parseSemver(String(raw || ''), { allowLeadingV: true }))
    .filter((parsed) => parsed && (includePrerelease || !parsed.isPrerelease))
    .sort((a, b) => compareSemver(b.version, a.version));
  return valid[0] ? valid[0].version : null;
}

function readGitTags(cwd) {
  try {
    return execFileSync('git', ['tag', '--list'], { cwd, encoding: 'utf8' })
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function readCommitsSinceTag(cwd, tag) {
  const args = tag
    ? ['log', `${tag}..HEAD`, '--format=%B%x1e']
    : ['log', '-n', '1', '--format=%B%x1e'];
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8' })
      .split('\x1e')
      .map((entry) => entry.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function findMatchingGitTag(tags, version) {
  const candidates = [`v${version}`, `V${version}`, version];
  return candidates.find((candidate) => tags.includes(candidate)) || null;
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function runCli(argv) {
  const [command, ...rest] = argv;
  const { positional, flags } = parseFlags(rest);
  const cwd = typeof flags.cwd === 'string' ? flags.cwd : process.cwd();

  switch (command) {
    case 'validate': {
      const parsed = parseSemver(positional[0], { allowLeadingV: !flags.strict });
      if (!parsed) {
        console.error(`Invalid SemVer 2.0.0 version: "${positional[0] ?? ''}"`);
        process.exit(1);
      }
      if (flags['docker-safe'] && parsed.build.length > 0) {
        console.error(`Version "${parsed.version}" contains build metadata (+) which is not valid in Docker tags`);
        process.exit(1);
      }
      console.log(parsed.version);
      return;
    }
    case 'compare': {
      console.log(String(compareSemver(positional[0], positional[1])));
      return;
    }
    case 'bump': {
      const next = bumpSemver(positional[0], positional[1], flags.preid || '', flags.build || '');
      console.log(next);
      return;
    }
    case 'highest': {
      const pkgPath = path.join(cwd, 'package.json');
      const pkgVersion = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version : '';
      const inputs = positional.length > 0 ? positional : [pkgVersion, ...readGitTags(cwd)];
      const highest = findHighestVersion(inputs, { includePrerelease: !flags['stable-only'] });
      if (!highest) {
        console.error('No valid SemVer 2.0.0 version found');
        process.exit(1);
      }
      console.log(highest);
      return;
    }
    case 'resolve-release': {
      const pkgPath = path.join(cwd, 'package.json');
      const pkgVersion = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version : '';
      const tags = readGitTags(cwd);
      const highest = findHighestVersion([pkgVersion, ...tags], { includePrerelease: true });
      if (!highest) {
        console.error('No valid SemVer 2.0.0 version found in package.json or git tags');
        process.exit(1);
      }

      const requestedRaw = typeof flags.version === 'string' ? flags.version.trim() : '';
      const releaseTypeRaw = typeof flags['release-type'] === 'string' ? flags['release-type'].trim() : 'auto';
      const preid = typeof flags.preid === 'string' ? flags.preid.trim() : '';

      let nextVersion;
      let appliedBump;

      if (requestedRaw) {
        const parsedReq = parseSemver(requestedRaw, { allowLeadingV: true });
        if (!parsedReq) {
          console.error(`Version "${requestedRaw}" must be a valid SemVer 2.0.0 string (e.g. 1.2.0 or 1.2.0-rc.1)`);
          process.exit(1);
        }
        if (flags['docker-safe'] && parsedReq.build.length > 0) {
          console.error(`Version "${parsedReq.version}" contains "+" build metadata which cannot be used in Docker tags`);
          process.exit(1);
        }
        if (compareSemver(parsedReq.version, highest) <= 0) {
          console.error(`Version "${parsedReq.version}" must have higher SemVer 2.0.0 precedence than ${highest}`);
          process.exit(1);
        }
        nextVersion = parsedReq.version;
        appliedBump = 'explicit';
      } else if (releaseTypeRaw === 'auto' || !releaseTypeRaw) {
        const baseTag = findMatchingGitTag(tags, highest);
        const commits = readCommitsSinceTag(cwd, baseTag);
        appliedBump = determineReleaseBumpFromCommits(commits);
        nextVersion = bumpSemver(highest, appliedBump);
      } else if (releaseTypeRaw === 'prerelease') {
        appliedBump = 'prerelease';
        nextVersion = bumpSemver(highest, 'prerelease', preid || 'rc');
      } else if (ALLOWED_RELEASE_TYPES.has(releaseTypeRaw)) {
        appliedBump = releaseTypeRaw;
        nextVersion = bumpSemver(highest, releaseTypeRaw, preid);
      } else {
        console.error(`Unsupported release type: "${releaseTypeRaw}"`);
        process.exit(1);
      }

      const parsedNext = parseSemver(nextVersion, { allowLeadingV: false });
      const payload = {
        highest,
        version: parsedNext.version,
        major: parsedNext.major,
        minor: parsedNext.minor,
        patch: parsedNext.patch,
        prerelease: parsedNext.prerelease,
        isPrerelease: parsedNext.isPrerelease,
        bump: appliedBump,
      };
      console.log(JSON.stringify(payload));
      return;
    }
    case 'parse': {
      const parsed = parseSemver(positional[0], { allowLeadingV: !flags.strict });
      if (!parsed) {
        console.error(`Invalid SemVer 2.0.0 version: "${positional[0] ?? ''}"`);
        process.exit(1);
      }
      console.log(JSON.stringify(parsed));
      return;
    }
    default:
      console.error('Usage: node scripts/semver.mjs <validate|compare|bump|highest|parse|resolve-release> [args]');
      process.exit(1);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    runCli(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
