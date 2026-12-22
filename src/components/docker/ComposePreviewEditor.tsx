import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  Info,
  Server,
  ShieldAlert,
} from 'lucide-react';
import type { AgentInfo, DockerSystemInfo } from '../../types';
import { copyTextToClipboard } from '../../utils/clipboard';

export interface ComposePreviewEditorProps {
  agents: AgentInfo[];
  dockerInfo: DockerSystemInfo;
  onAddToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

interface ComposeLintIssue {
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export function buildComposePreviewYaml(agents: AgentInfo[]): string {
  const lines: string[] = ['services:'];
  for (const ag of agents) {
    const svcName = ag.id.replace(/[^a-zA-Z0-9_-]/g, '-');
    const port = ag.defaultPort || 8080;
    const image = ag.dockerImage || `clawdock/${svcName}:latest`;
    lines.push(`  ${svcName}:`);
    lines.push(`    image: ${image}`);
    lines.push(`    container_name: ${ag.containerName || svcName}`);
    lines.push('    restart: unless-stopped');
    lines.push('    ports:');
    lines.push(`      - "127.0.0.1:${port}:${port}"`);
    lines.push('    volumes:');
    lines.push(`      - ./data/${svcName}:/data`);
    lines.push('    healthcheck:');
    lines.push(`      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:${port}/health || exit 1"]`);
    lines.push('      interval: 30s');
    lines.push('      timeout: 5s');
    lines.push('      retries: 3');
    lines.push('');
  }
  return lines.join('\n').trimEnd() + '\n';
}

export function validateComposeYaml(yaml: string): ComposeLintIssue[] {
  const issues: ComposeLintIssue[] = [];
  if (!yaml.trim()) {
    return [{ severity: 'error', message: 'Compose definition is empty.' }];
  }
  if (!/^\s*services\s*:/m.test(yaml)) {
    issues.push({ severity: 'error', message: 'Missing top-level "services:" key.' });
  }
  if (/privileged\s*:\s*true/i.test(yaml)) {
    issues.push({ severity: 'warning', message: 'Privileged container mode detected; avoid unless strictly required.' });
  }
  if (/network_mode\s*:\s*["']?host["']?/i.test(yaml)) {
    issues.push({ severity: 'warning', message: 'Host network mode bypasses container network isolation.' });
  }
  if (!/restart\s*:/i.test(yaml)) {
    issues.push({ severity: 'info', message: 'No restart policy configured (consider "unless-stopped").' });
  }
  if (!/healthcheck\s*:/i.test(yaml)) {
    issues.push({ severity: 'info', message: 'No healthcheck block defined for automatic readiness checks.' });
  }

  // Detect duplicate host port bindings
  const portCounts = new Map<string, number>();
  const portRegex = /-\s*["']?(?:\d{1,3}(?:\.\d{1,3}){3}:)?(\d{2,5}):\d{2,5}["']?/g;
  let match: RegExpExecArray | null;
  while ((match = portRegex.exec(yaml)) !== null) {
    const hostPort = match[1];
    portCounts.set(hostPort, (portCounts.get(hostPort) || 0) + 1);
  }
  for (const [port, count] of portCounts.entries()) {
    if (count > 1) {
      issues.push({ severity: 'error', message: `Duplicate host port binding detected on port ${port} (${count} services).` });
    }
  }

  // Warn on wildcard 0.0.0.0 bindings
  if (/0\.0\.0\.0:\d+:\d+/.test(yaml)) {
    issues.push({ severity: 'warning', message: 'Wildcard 0.0.0.0 port binding exposes the service on all network interfaces.' });
  }

  if (issues.length === 0) {
    issues.push({ severity: 'info', message: 'No structural, port-conflict, or isolation issues detected.' });
  }
  return issues;
}

export const ComposePreviewEditor: React.FC<ComposePreviewEditorProps> = ({
  agents,
  dockerInfo,
  onAddToast,
}) => {
  const [yaml, setYaml] = useState(() => buildComposePreviewYaml(agents));
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const issues = useMemo(() => validateComposeYaml(yaml), [yaml]);
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  const handleCopy = async (text: string, key: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      onAddToast?.('success', 'Copied', 'Copied to clipboard.');
      setTimeout(() => setCopiedKey(null), 1600);
    }
  };

  const handleDownload = () => {
    const blob = new Blob([yaml], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'docker-compose.preview.yml';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onAddToast?.('success', 'Downloaded Preview', 'Saved docker-compose.preview.yml locally.');
  };

  return (
    <div className="space-y-4" data-testid="compose-preview-editor">
      {/* Live Container Diagnostics Summary */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-indigo-500" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Live Container Diagnostics Matrix
            </h3>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            Docker {dockerInfo.dockerAvailable ? 'reachable' : 'unavailable'} · {dockerInfo.runningContainers}/{dockerInfo.totalContainers} running
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          {agents.map((ag) => {
            const containerRef = ag.containerName || ag.id;
            const inspectCmd = `docker inspect ${containerRef}`;
            const logsCmd = `docker logs --tail 100 ${containerRef}`;
            return (
              <div
                key={ag.id}
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-white">{ag.name}</span>
                  <span
                    className={`px-2 py-0.5 rounded font-mono text-[10px] uppercase ${
                      ag.status === 'running'
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                        : ag.status === 'error'
                          ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {ag.status}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono text-slate-600 dark:text-slate-400">
                  <span>Port: :{ag.defaultPort || 8080}</span>
                  <span>Image: {(ag.dockerImage || 'default').split('/').pop()}</span>
                  <span>CPU: {ag.status !== 'running' ? 'Offline' : !dockerInfo.dockerAvailable || ag.cpuUsagePct === undefined || ag.cpuUsagePct === null ? 'N/A' : `${ag.cpuUsagePct}%`}</span>
                  <span>Memory: {ag.status !== 'running' ? 'Offline' : !dockerInfo.dockerAvailable || ag.memoryUsageMb === undefined || ag.memoryUsageMb === null ? 'N/A' : `${ag.memoryUsageMb} MB`}</span>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleCopy(inspectCmd, `inspect-${ag.id}`)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[10px] font-mono text-slate-700 dark:text-slate-300"
                  >
                    {copiedKey === `inspect-${ag.id}` ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                    docker inspect
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopy(logsCmd, `logs-${ag.id}`)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[10px] font-mono text-slate-700 dark:text-slate-300"
                  >
                    {copiedKey === `logs-${ag.id}` ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                    docker logs
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Interactive Compose Preview & Validator */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileCode2 className="w-4 h-4 text-indigo-500" />
              <div>
                <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                  Interactive Compose Preview &amp; Validator
                </h3>
                <p className="text-[11px] text-slate-500">
                  Draft and lint Compose YAML safely without modifying repository files.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setYaml(buildComposePreviewYaml(agents))}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300"
              >
                Regenerate
              </button>
              <button
                type="button"
                onClick={() => void handleCopy(yaml, 'compose-yaml')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300"
              >
                {copiedKey === 'compose-yaml' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                Copy
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold"
              >
                <Download className="w-3 h-3" />
                Download
              </button>
            </div>
          </div>

          <textarea
            aria-label="Compose YAML preview editor"
            value={yaml}
            onChange={(e) => setYaml(e.target.value)}
            spellCheck={false}
            rows={18}
            className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-950 text-emerald-300 font-mono text-[11px] leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>

        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-bold uppercase tracking-wider text-slate-500">Validation Results</h3>
            <span className="font-mono text-[10px]">
              {errorCount > 0 ? (
                <span className="text-rose-500">{errorCount} errors</span>
              ) : warningCount > 0 ? (
                <span className="text-amber-500">{warningCount} warnings</span>
              ) : (
                <span className="text-emerald-500">Clean</span>
              )}
            </span>
          </div>

          <div className="space-y-2">
            {issues.map((issue, idx) => (
              <div
                key={idx}
                className={`p-2.5 rounded-xl border flex items-start gap-2 ${
                  issue.severity === 'error'
                    ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                    : issue.severity === 'warning'
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      : 'border-emerald-500/25 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {issue.severity === 'error' ? (
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                ) : issue.severity === 'warning' ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                ) : errorCount === 0 && warningCount === 0 ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                ) : (
                  <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                )}
                <span className="text-[11px] leading-snug">{issue.message}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ComposePreviewEditor;
