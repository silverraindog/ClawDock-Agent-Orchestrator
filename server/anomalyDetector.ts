/**
 * Statistical anomaly detection engine for fleet logs and telemetry.
 * Pure mathematical scoring (zero LLM calls):
 *  - Z-score error burst detection
 *  - EWMA latency drift tracking
 *  - Shannon entropy shift on tokenized log messages (detects novel stack traces/corrupted payloads)
 *  - Normalized error fingerprinting for repeated-failure clustering
 */

export interface AnomalyFinding {
  id: string;
  agentId: string;
  severity: 'info' | 'warning' | 'critical';
  score: number; // 0-100
  detector: 'zscore-burst' | 'ewma-latency' | 'entropy-shift' | 'fingerprint-repeat' | 'status-anomaly';
  title: string;
  summary: string;
  baseline: number;
  current: number;
  metricUnit: string;
  sampleFingerprint?: string;
  sampleLog?: string;
  recommendedPlaybook?: string;
  detectedAt: string;
}

export interface AgentAnomalySummary {
  agentId: string;
  status: string;
  score: number;
  errorCount: number;
  warnCount: number;
  totalLogs: number;
  entropy: number;
  avgLatencyMs: number;
  latencyZScore: number;
  topFingerprints: Array<{ pattern: string; count: number; level: string }>;
  findings: AnomalyFinding[];
}

export interface FleetAnomalyReport {
  generatedAt: string;
  fleetScore: number;
  totalFindings: number;
  criticalCount: number;
  warningCount: number;
  agents: AgentAnomalySummary[];
  findings: AnomalyFinding[];
}

const ERROR_RE = /\b(error|err|fatal|panic|exception|traceback|crash|failed|timeout|econnrefused|enoent|eacces|oom|5\d{2})\b/i;
const WARN_RE = /\b(warn|warning|degraded|retry|slow|throttl|fallback|429)\b/i;

export function fingerprintLogLine(line: string): string {
  return String(line || '')
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<TS>')
    .replace(/\b\d{2}:\d{2}:\d{2}\b/g, '<TIME>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<HEX>')
    .replace(/\b\d+(?:\.\d+)?ms\b/gi, '<MS>')
    .replace(/\b\d+\b/g, '<N>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export function computeShannonEntropy(lines: string[]): number {
  if (lines.length === 0) return 0;
  const freq = new Map<string, number>();
  let totalTokens = 0;
  for (const line of lines) {
    const tokens = line
      .toLowerCase()
      .split(/[^a-z0-9_.:/-]+/)
      .filter((t) => t.length >= 2);
    for (const tok of tokens) {
      freq.set(tok, (freq.get(tok) || 0) + 1);
      totalTokens += 1;
    }
  }
  if (totalTokens === 0) return 0;
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / totalTokens;
    entropy -= p * Math.log2(p);
  }
  return Number(entropy.toFixed(3));
}

export function computeZScore(series: number[], value: number): number {
  if (series.length < 3) return 0;
  const mean = series.reduce((a, b) => a + b, 0) / series.length;
  const variance = series.reduce((acc, v) => acc + (v - mean) ** 2, 0) / series.length;
  const std = Math.sqrt(variance);
  if (std < 0.001) return value > mean ? 3.5 : 0;
  return Number(((value - mean) / std).toFixed(2));
}

export function computeEwma(series: number[], alpha = 0.3): number {
  if (series.length === 0) return 0;
  let ewma = series[0];
  for (let i = 1; i < series.length; i += 1) {
    ewma = alpha * series[i] + (1 - alpha) * ewma;
  }
  return Number(ewma.toFixed(2));
}

export interface AgentInputState {
  status: string;
  logs?: string[];
  latencyHistory?: number[];
  uptimeHistory?: number[];
  avgLatencyMs?: number;
}

export function analyzeFleetAnomalies(
  agentStates: Record<string, AgentInputState>,
  requestLogs: Array<{ status: number; durationMs: number; pathname: string; timestamp: string }> = []
): FleetAnomalyReport {
  const now = new Date().toISOString();
  const agentSummaries: AgentAnomalySummary[] = [];
  const allFindings: AnomalyFinding[] = [];

  for (const [agentId, st] of Object.entries(agentStates)) {
    const logs = Array.isArray(st.logs) ? st.logs.map(String) : [];
    const findings: AnomalyFinding[] = [];
    const fpCounts = new Map<string, { count: number; level: string; sample: string }>();
    let errorCount = 0;
    let warnCount = 0;

    for (const line of logs) {
      const isErr = ERROR_RE.test(line);
      const isWarn = !isErr && WARN_RE.test(line);
      if (isErr) errorCount += 1;
      if (isWarn) warnCount += 1;
      const fp = fingerprintLogLine(line);
      const prev = fpCounts.get(fp);
      const level = isErr ? 'error' : isWarn ? 'warn' : 'info';
      if (prev) {
        prev.count += 1;
      } else {
        fpCounts.set(fp, { count: 1, level, sample: line.slice(0, 180) });
      }
    }

    const topFingerprints = Array.from(fpCounts.entries())
      .map(([pattern, info]) => ({ pattern, count: info.count, level: info.level, sample: info.sample }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    const entropy = computeShannonEntropy(logs);
    const activeLatencies = (st.latencyHistory || []).filter((n) => typeof n === 'number' && n > 0);
    const currentLatency = activeLatencies.length > 0 ? activeLatencies[activeLatencies.length - 1] : st.avgLatencyMs || 0;
    const baselineLatencies = activeLatencies.length > 3 ? activeLatencies.slice(0, -1) : activeLatencies;
    const ewmaLatency = computeEwma(baselineLatencies);
    const latencyZScore = computeZScore(baselineLatencies, currentLatency);

    let agentScore = 0;

    if (st.status === 'error' || st.status === 'crashed') {
      agentScore += 65;
      findings.push({
        id: `anom_${agentId}_status`,
        agentId,
        severity: 'critical',
        score: 85,
        detector: 'status-anomaly',
        title: `Container state anomaly (${st.status})`,
        summary: `Agent ${agentId} entered abnormal runtime state "${st.status}".`,
        baseline: 1,
        current: 0,
        metricUnit: 'up',
        recommendedPlaybook: 'pb-auto-restart-down',
        detectedAt: now,
      });
    } else if (st.status === 'warning') {
      agentScore += 35;
      findings.push({
        id: `anom_${agentId}_warn_status`,
        agentId,
        severity: 'warning',
        score: 52,
        detector: 'status-anomaly',
        title: 'Health probe degradation',
        summary: `Agent ${agentId} is reporting repeated warning health probes.`,
        baseline: 1,
        current: 0.5,
        metricUnit: 'health',
        recommendedPlaybook: 'pb-auto-restart-down',
        detectedAt: now,
      });
    }

    const errRatio = logs.length > 0 ? errorCount / logs.length : 0;
    if (errorCount > 0 && (errRatio >= 0.2 || errorCount >= 3)) {
      const burstScore = Math.min(95, Math.round(35 + errRatio * 60 + Math.min(errorCount, 10) * 3));
      agentScore += Math.round(burstScore * 0.6);
      findings.push({
        id: `anom_${agentId}_err_burst`,
        agentId,
        severity: errRatio >= 0.35 || errorCount >= 5 ? 'critical' : 'warning',
        score: burstScore,
        detector: 'zscore-burst',
        title: `Log error burst detected (${Math.round(errRatio * 100)}%)`,
        summary: `${errorCount} error lines found in the last ${logs.length} log entries for ${agentId}.`,
        baseline: 5,
        current: Math.round(errRatio * 100),
        metricUnit: '%',
        recommendedPlaybook: 'pb-error-spike-snapshot',
        detectedAt: now,
      });
    }

    if (latencyZScore >= 2.0 && currentLatency >= 120) {
      const latScore = Math.min(92, Math.round(35 + latencyZScore * 16));
      agentScore += Math.round(latScore * 0.5);
      findings.push({
        id: `anom_${agentId}_latency`,
        agentId,
        severity: latencyZScore >= 3.0 ? 'critical' : 'warning',
        score: latScore,
        detector: 'ewma-latency',
        title: `EWMA latency drift (${latencyZScore}σ)`,
        summary: `Latest latency (${currentLatency}ms) diverged above EWMA baseline (${ewmaLatency}ms).`,
        baseline: ewmaLatency,
        current: currentLatency,
        metricUnit: 'ms',
        recommendedPlaybook: 'pb-high-latency-fallback',
        detectedAt: now,
      });
    }

    const repeatingError = topFingerprints.find((f) => f.level === 'error' && f.count >= 2);
    if (repeatingError) {
      const repScore = Math.min(90, 30 + repeatingError.count * 12);
      agentScore += 20;
      findings.push({
        id: `anom_${agentId}_repeat`,
        agentId,
        severity: repeatingError.count >= 4 ? 'critical' : 'warning',
        score: repScore,
        detector: 'fingerprint-repeat',
        title: `Repeated error signature (${repeatingError.count}×)`,
        summary: `Normalized log pattern repeated ${repeatingError.count} times.`,
        baseline: 1,
        current: repeatingError.count,
        metricUnit: 'hits',
        sampleFingerprint: repeatingError.pattern,
        sampleLog: repeatingError.sample,
        recommendedPlaybook: 'pb-error-spike-snapshot',
        detectedAt: now,
      });
    }

    if (logs.length >= 4 && entropy > 4.6) {
      agentScore += 14;
      findings.push({
        id: `anom_${agentId}_entropy`,
        agentId,
        severity: 'info',
        score: 38,
        detector: 'entropy-shift',
        title: `Elevated log entropy (${entropy} bits)`,
        summary: `High token diversity suggests novel runtime output, stack dumps, or unstructured payloads.`,
        baseline: 3.6,
        current: entropy,
        metricUnit: 'bits',
        detectedAt: now,
      });
    }

    const boundedScore = Math.min(100, Math.max(0, agentScore));
    allFindings.push(...findings);
    agentSummaries.push({
      agentId,
      status: st.status,
      score: boundedScore,
      errorCount,
      warnCount,
      totalLogs: logs.length,
      entropy,
      avgLatencyMs: Math.round(st.avgLatencyMs || ewmaLatency || 0),
      latencyZScore,
      topFingerprints: topFingerprints.map(({ pattern, count, level }) => ({ pattern, count, level })),
      findings,
    });
  }

  // Analyze API request log error rate spikes
  if (requestLogs.length >= 10) {
    const serverErrors = requestLogs.filter((r) => r.status >= 500).length;
    const errPct = Number(((serverErrors / requestLogs.length) * 100).toFixed(1));
    if (serverErrors >= 2 || errPct >= 10) {
      allFindings.push({
        id: 'anom_api_5xx_spike',
        agentId: 'control-plane',
        severity: errPct >= 15 ? 'critical' : 'warning',
        score: Math.min(90, Math.round(30 + errPct * 2)),
        detector: 'zscore-burst',
        title: `API 5xx response spike (${errPct}%)`,
        summary: `${serverErrors} HTTP 5xx responses recorded across the last ${requestLogs.length} API calls.`,
        baseline: 1.0,
        current: errPct,
        metricUnit: '%',
        recommendedPlaybook: 'pb-error-spike-snapshot',
        detectedAt: now,
      });
    }
  }

  allFindings.sort((a, b) => b.score - a.score);
  const fleetScore =
    agentSummaries.length > 0
      ? Math.round(agentSummaries.reduce((sum, a) => sum + a.score, 0) / agentSummaries.length)
      : 0;

  return {
    generatedAt: now,
    fleetScore,
    totalFindings: allFindings.length,
    criticalCount: allFindings.filter((f) => f.severity === 'critical').length,
    warningCount: allFindings.filter((f) => f.severity === 'warning').length,
    agents: agentSummaries.sort((a, b) => b.score - a.score),
    findings: allFindings,
  };
}
