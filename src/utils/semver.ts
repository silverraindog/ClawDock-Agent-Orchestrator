/**
 * Semantic Versioning 2.0.0 (https://semver.org/) parser, validator, comparator,
 * differ, bumper, and Conventional Commits release-level detector.
 */

export const SEMVER_CORE_SOURCE =
  '(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)' +
  '(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?' +
  '(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?';

/** Official strict SemVer 2.0.0 regular expression (no leading "v"). */
export const SEMVER_REGEX = new RegExp(`^${SEMVER_CORE_SOURCE}$`);

/** SemVer 2.0.0 regular expression allowing an optional leading "v" or "V" tag prefix. */
export const SEMVER_WITH_V_REGEX = new RegExp(`^[vV]?${SEMVER_CORE_SOURCE}$`);

const NUMERIC_IDENTIFIER_RE = /^(?:0|[1-9]\d*)$/;
const PRERELEASE_IDENT_RE = /^(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)$/;
const BUILD_IDENT_RE = /^[0-9a-zA-Z-]+$/;
const BREAKING_HEADER_RE = /^[a-z][a-z0-9-]*(?:\([^)]+\))?!:/i;
const BREAKING_FOOTER_RE = /^BREAKING[ -]CHANGE:\s+/;
const FEAT_HEADER_RE = /^feat(?:\([^)]+\))?:/i;

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: readonly string[];
  build: readonly string[];
  /** Canonical SemVer 2.0.0 string without leading "v". */
  version: string;
  raw: string;
}

export interface SemverMetadata {
  valid: boolean;
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  build: string[];
  version: string;
  isPrerelease: boolean;
  spec: '2.0.0';
}

export type SemverReleaseType =
  | 'major'
  | 'minor'
  | 'patch'
  | 'premajor'
  | 'preminor'
  | 'prepatch'
  | 'prerelease';

export type SemverDiffType = 'major' | 'minor' | 'patch' | 'prerelease' | 'build' | null;

export interface ParseSemverOptions {
  /** Allow an optional leading "v" or "V" prefix (defaults to true). */
  allowLeadingV?: boolean;
}

export interface FormatSemverOptions {
  includeV?: boolean;
  includeBuild?: boolean;
}

export function parseSemver(
  value: unknown,
  options: ParseSemverOptions = {}
): ParsedSemver | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const allowLeadingV = options.allowLeadingV !== false;
  const regex = allowLeadingV ? SEMVER_WITH_V_REGEX : SEMVER_REGEX;
  const match = regex.exec(trimmed);
  if (!match) return null;

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }

  const prerelease = match[4] ? match[4].split('.') : [];
  const build = match[5] ? match[5].split('.') : [];
  const version = formatSemver({ major, minor, patch, prerelease, build });

  return {
    major,
    minor,
    patch,
    prerelease,
    build,
    version,
    raw: trimmed,
  };
}

export function isValidSemver(value: unknown, options: ParseSemverOptions = {}): boolean {
  return parseSemver(value, options) !== null;
}

export function isPrerelease(value: unknown, options: ParseSemverOptions = {}): boolean {
  const parsed = parseSemver(value, options);
  return parsed !== null && parsed.prerelease.length > 0;
}

/** OCI/Docker tags cannot contain "+" build metadata characters. */
export function isDockerSafeSemver(value: unknown, options: ParseSemverOptions = {}): boolean {
  const parsed = parseSemver(value, options);
  return parsed !== null && parsed.build.length === 0;
}

export function formatSemver(
  parsed: Pick<ParsedSemver, 'major' | 'minor' | 'patch' | 'prerelease' | 'build'>,
  options: FormatSemverOptions = {}
): string {
  const { includeV = false, includeBuild = true } = options;
  let result = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  if (parsed.prerelease.length > 0) {
    result += `-${parsed.prerelease.join('.')}`;
  }
  if (includeBuild && parsed.build.length > 0) {
    result += `+${parsed.build.join('.')}`;
  }
  return includeV ? `v${result}` : result;
}

export function normalizeSemver(version?: string, fallback = '1.0.0'): string {
  const parsed = parseSemver(version, { allowLeadingV: true });
  return parsed ? parsed.version : fallback;
}

function compareIdentifier(a: string, b: string): -1 | 0 | 1 {
  if (a === b) return 0;
  const aNum = NUMERIC_IDENTIFIER_RE.test(a);
  const bNum = NUMERIC_IDENTIFIER_RE.test(b);

  if (aNum && bNum) {
    const ba = BigInt(a);
    const bb = BigInt(b);
    return ba < bb ? -1 : 1;
  }
  // SemVer 2.0.0 §11.4.3: Numeric identifiers always have lower precedence than non-numeric.
  if (aNum) return -1;
  if (bNum) return 1;
  // SemVer 2.0.0 §11.4.2: Lexical comparison in ASCII sort order.
  return a < b ? -1 : 1;
}

/**
 * Compares two SemVer 2.0.0 strings according to Section 11 precedence rules.
 * Build metadata is ignored for precedence.
 */
export function compareSemver(a?: string, b?: string): -1 | 0 | 1 {
  const pa = parseSemver(normalizeSemver(a, '0.0.0'), { allowLeadingV: true })!;
  const pb = parseSemver(normalizeSemver(b, '0.0.0'), { allowLeadingV: true })!;

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  // SemVer 2.0.0 §11.3: Normal release has higher precedence than pre-release.
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    const cmp = compareIdentifier(aPre[i], bPre[i]);
    if (cmp !== 0) return cmp;
  }
  // SemVer 2.0.0 §11.4.4: Larger set of pre-release fields has higher precedence.
  if (aPre.length === bPre.length) return 0;
  return aPre.length > bPre.length ? 1 : -1;
}

/**
 * Sorts version strings using SemVer 2.0.0 precedence.
 * Non-SemVer entries are placed after valid entries in their original relative order.
 */
export function sortSemver(
  versions: readonly string[],
  direction: 'asc' | 'desc' = 'desc'
): string[] {
  const factor = direction === 'asc' ? 1 : -1;
  return versions
    .map((value, index) => ({ value, index, parsed: parseSemver(value, { allowLeadingV: true }) }))
    .sort((a, b) => {
      if (a.parsed && b.parsed) {
        const cmp = compareSemver(a.parsed.version, b.parsed.version);
        if (cmp !== 0) return cmp * factor;
        return a.index - b.index;
      }
      if (a.parsed) return -1;
      if (b.parsed) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.value);
}

/** Returns the highest-order SemVer 2.0.0 component that differs between two versions. */
export function diffSemver(from: string, to: string): SemverDiffType {
  const pf = parseSemver(from, { allowLeadingV: true });
  const pt = parseSemver(to, { allowLeadingV: true });
  if (!pf || !pt) return null;

  if (pf.major !== pt.major) return 'major';
  if (pf.minor !== pt.minor) return 'minor';
  if (pf.patch !== pt.patch) return 'patch';
  if (pf.prerelease.join('.') !== pt.prerelease.join('.')) return 'prerelease';
  if (pf.build.join('.') !== pt.build.join('.')) return 'build';
  return null;
}

function parseIdentifiers(raw: string | undefined, pattern: RegExp, label: string): string[] {
  if (!raw) return [];
  const parts = raw.split('.');
  for (const part of parts) {
    if (!pattern.test(part)) {
      throw new Error(`Invalid SemVer ${label} identifier: "${part}"`);
    }
  }
  return parts;
}

/** Increments a valid SemVer 2.0.0 string according to Sections 6–10. */
export function bumpSemver(
  version: string,
  release: SemverReleaseType,
  preid?: string,
  build?: string
): string {
  const parsed = parseSemver(version, { allowLeadingV: true });
  if (!parsed) {
    throw new Error(`Invalid SemVer 2.0.0 version: "${version}"`);
  }

  const preParts = parseIdentifiers(preid, PRERELEASE_IDENT_RE, 'pre-release');
  const buildParts = parseIdentifiers(build, BUILD_IDENT_RE, 'build metadata');

  let { major, minor, patch } = parsed;
  let prerelease: string[] = [];

  switch (release) {
    case 'major':
      if (minor !== 0 || patch !== 0 || parsed.prerelease.length === 0) {
        major += 1;
      }
      minor = 0;
      patch = 0;
      break;
    case 'minor':
      if (patch !== 0 || parsed.prerelease.length === 0) {
        minor += 1;
      }
      patch = 0;
      break;
    case 'patch':
      if (parsed.prerelease.length === 0) {
        patch += 1;
      }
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
      if (parsed.prerelease.length === 0) {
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
          if (NUMERIC_IDENTIFIER_RE.test(nextPre[i])) {
            nextPre[i] = (BigInt(nextPre[i]) + 1n).toString();
            incremented = true;
            break;
          }
        }
        if (!incremented) {
          nextPre.push('0');
        }
        prerelease = nextPre;
      }
      break;
  }

  return formatSemver({ major, minor, patch, prerelease, build: buildParts });
}

/**
 * Derives the next SemVer 2.0.0 release level from Conventional Commit messages.
 * - "BREAKING CHANGE:" / "BREAKING-CHANGE:" footer or "type!:" header -> "major"
 * - "feat:" / "feat(scope):" header -> "minor"
 * - everything else -> "patch"
 */
export function determineReleaseBumpFromCommits(
  commitMessages: readonly string[]
): 'major' | 'minor' | 'patch' {
  let bump: 'major' | 'minor' | 'patch' = 'patch';
  for (const rawMessage of commitMessages) {
    const lines = String(rawMessage || '')
      .replace(/\r\n/g, '\n')
      .split('\n');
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

export function toSemverMetadata(version: string, fallback = '0.0.0'): SemverMetadata {
  const parsed = parseSemver(version, { allowLeadingV: true });
  if (!parsed) {
    const fb = parseSemver(fallback, { allowLeadingV: true });
    return {
      valid: false,
      major: fb?.major ?? 0,
      minor: fb?.minor ?? 0,
      patch: fb?.patch ?? 0,
      prerelease: fb ? [...fb.prerelease] : [],
      build: fb ? [...fb.build] : [],
      version: fb?.version ?? '0.0.0',
      isPrerelease: Boolean(fb && fb.prerelease.length > 0),
      spec: '2.0.0',
    };
  }
  return {
    valid: true,
    major: parsed.major,
    minor: parsed.minor,
    patch: parsed.patch,
    prerelease: [...parsed.prerelease],
    build: [...parsed.build],
    version: parsed.version,
    isPrerelease: parsed.prerelease.length > 0,
    spec: '2.0.0',
  };
}
