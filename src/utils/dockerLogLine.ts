export interface ParsedDockerLogLine {
  hasTimestamp: boolean;
  rawTimestamp: string;
  timestamp: string;
  message: string;
}

const DOCKER_RFC3339_PREFIX_RE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\s+(.*)$/;

export function parseDockerTimestampedLine(line: string): ParsedDockerLogLine {
  const safeLine = typeof line === 'string' ? line : String(line ?? '');
  const match = safeLine.match(DOCKER_RFC3339_PREFIX_RE);
  if (!match) {
    return {
      hasTimestamp: false,
      rawTimestamp: '',
      timestamp: '',
      message: safeLine,
    };
  }

  const rawTs = match[1];
  const rest = match[2] ?? '';
  let formatted = rawTs;

  const timePartMatch = rawTs.match(/T(\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)/);
  if (timePartMatch) {
    const datePart = rawTs.slice(0, 10);
    formatted = `${datePart} ${timePartMatch[1]}Z`;
  }

  return {
    hasTimestamp: true,
    rawTimestamp: rawTs,
    timestamp: formatted,
    message: rest,
  };
}

export function formatDockerLogsCommand(
  containerId?: string,
  containerName?: string,
  agentId?: string
): string {
  const target = (containerId || containerName || agentId || 'agent').trim();
  return `docker logs -f -t ${target}`;
}
