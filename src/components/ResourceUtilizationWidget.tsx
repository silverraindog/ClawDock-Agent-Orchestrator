import React, { useState, useEffect } from 'react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend
} from 'recharts';
import { Cpu } from 'lucide-react';
import { AgentInfo } from '../types';

export const ResourceUtilizationWidget: React.FC<{ runningAgents: AgentInfo[] }> = ({ runningAgents }) => {
  const [data, setData] = useState<{ time: string; cpu: number; mem: number; name: string }[]>([]);
  const agentsWithMetrics = runningAgents.filter(
    (a) => typeof a.cpuUsagePct === 'number' && a.cpuUsagePct > 0 || (typeof a.memoryUsageMb === 'number' && a.memoryUsageMb > 0)
  );
  const telemetrySig = agentsWithMetrics
    .map((a) => `${a.id}:${Math.round(a.cpuUsagePct || 0)}:${Math.round(a.memoryUsageMb || 0)}`)
    .join('|');

  useEffect(() => {
    if (agentsWithMetrics.length === 0) return;
    const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const newData = agentsWithMetrics.map((agent) => ({
      time: now,
      cpu: agent.cpuUsagePct || 0,
      mem: agent.memoryUsageMb || 0,
      name: agent.name,
    }));
    setData((prev) => [...prev, ...newData].slice(-20));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [telemetrySig]);

  const badgeLabel = runningAgents.length === 0 ? 'Offline' : data.length === 0 ? 'N/A' : 'Live';

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 p-5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
          <Cpu className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          Resource Utilization (CPU/Memory)
        </h3>
        <span
          className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase border ${
            badgeLabel === 'Live'
              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
          }`}
        >
          {badgeLabel}
        </span>
      </div>
      {data.length === 0 ? (
        <div className="h-64 w-full flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center px-4">
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            {runningAgents.length === 0 ? 'All agents are offline' : 'Docker resource telemetry unavailable (N/A)'}
          </span>
          <span className="text-[11px] text-slate-500 mt-1">
            {runningAgents.length === 0
              ? 'Start a container to stream live CPU and memory metrics.'
              : 'Connect the Docker socket to record real CPU and memory samples.'}
          </span>
        </div>
      ) : (
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis dataKey="time" stroke="#64748b" fontSize={11} />
              <YAxis yAxisId="left" stroke="#6366f1" fontSize={11} />
              <YAxis yAxisId="right" orientation="right" stroke="#10b981" fontSize={11} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155' }} />
              <Legend />
              <Area yAxisId="left" type="monotone" dataKey="cpu" name="CPU (%)" stroke="#6366f1" fill="#6366f1" isAnimationActive={false} />
              <Area yAxisId="right" type="monotone" dataKey="mem" name="Memory (MB)" stroke="#10b981" fill="#10b981" isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
};
