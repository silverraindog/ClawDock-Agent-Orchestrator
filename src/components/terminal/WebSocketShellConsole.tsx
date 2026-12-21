import React, { useEffect, useRef, useState } from 'react';
import { Terminal, Wifi, WifiOff, Trash2, RotateCw, CornerDownLeft } from 'lucide-react';
import { getOperatorSessionToken } from '../../utils/api/enterprise';

interface ShellLine {
  id: string;
  kind: 'banner' | 'cmd' | 'out' | 'err';
  text: string;
  timestamp: string;
}

interface WebSocketShellConsoleProps {
  agentId: string;
  agentName: string;
}

const QUICK_COMMANDS = ['help', 'ls', 'ps', 'uptime', 'free -m', 'df -h', 'tail -n 5 /var/log/agent.log', 'env'];

export const WebSocketShellConsole: React.FC<WebSocketShellConsoleProps> = ({ agentId, agentName }) => {
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [shellMode, setShellMode] = useState<'docker-live' | 'preview-shell' | ''>('');
  const [cwd, setCwd] = useState(`/workspace/${agentId}`);
  const [lines, setLines] = useState<ShellLine[]>([]);
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const wsRef = useRef<WebSocket | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const reconnectRef = useRef<number | null>(null);

  const pushLine = (kind: ShellLine['kind'], text: string) => {
    setLines((prev) => [
      ...prev.slice(-240),
      {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind,
        text,
        timestamp: new Date().toLocaleTimeString(),
      },
    ]);
  };

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lines]);

  useEffect(() => {
    let closedByEffect = false;

    const connect = () => {
      if (closedByEffect) return;
      setStatus('connecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/terminal?agentId=${encodeURIComponent(agentId)}`);
      wsRef.current = ws;

      ws.onopen = () => {
        setStatus('connected');
        const tok = getOperatorSessionToken();
        if (tok) {
          ws.send(JSON.stringify({ type: 'auth', token: tok }));
        }
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === 'connected') {
            setShellMode(msg.mode || 'preview-shell');
            if (msg.cwd) setCwd(msg.cwd);
            pushLine('banner', msg.banner || `Connected to ${agentId}`);
          } else if (msg.type === 'switched') {
            if (msg.cwd) setCwd(msg.cwd);
            pushLine('banner', `Switched shell context to ${msg.agentId}`);
          } else if (msg.type === 'clear') {
            setLines([]);
          } else if (msg.type === 'output') {
            pushLine(msg.exitCode && msg.exitCode !== 0 ? 'err' : 'out', String(msg.output || ''));
          }
        } catch {
          pushLine('out', String(evt.data));
        }
      };

      ws.onclose = () => {
        if (closedByEffect) return;
        setStatus('disconnected');
        reconnectRef.current = window.setTimeout(connect, 2500);
      };

      ws.onerror = () => {
        if (!closedByEffect) setStatus('disconnected');
      };
    };

    setLines([]);
    connect();

    return () => {
      closedByEffect = true;
      if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [agentId]);

  const sendCommand = (raw: string) => {
    const cmd = raw.trim();
    if (!cmd) return;
    pushLine('cmd', `${cwd} $ ${cmd}`);
    setHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 40));
    setHistoryIdx(-1);
    setInput('');
    if (cmd === 'clear') {
      setLines([]);
      return;
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'exec', command: cmd }));
    } else {
      pushLine('err', 'WebSocket disconnected. Reconnecting…');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(historyIdx + 1, history.length - 1);
      setHistoryIdx(next);
      setInput(history[next]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setInput('');
        return;
      }
      const next = historyIdx - 1;
      setHistoryIdx(next);
      setInput(history[next]);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-100 overflow-hidden shadow-2xl">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-800 bg-slate-900">
        <div className="flex items-center gap-2.5">
          <Terminal className="w-4 h-4 text-emerald-400" />
          <span className="text-xs font-mono font-bold text-white">{agentName} Shell</span>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${
              status === 'connected'
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                : status === 'connecting'
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                  : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
            }`}
          >
            {status === 'connected' ? <Wifi className="w-3 h-3" /> : status === 'connecting' ? <RotateCw className="w-3 h-3 animate-spin" /> : <WifiOff className="w-3 h-3" />}
            {status}
          </span>
          {shellMode && (
            <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-800 text-slate-300 border border-slate-700">
              {shellMode}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setLines([])}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-mono text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 border border-slate-700"
        >
          <Trash2 className="w-3 h-3" />
          Clear
        </button>
      </div>

      <div className="px-3 py-2 border-b border-slate-800/80 bg-slate-900/60 flex items-center gap-1.5 flex-wrap">
        <span className="text-[10px] font-mono text-slate-400 mr-1">Quick:</span>
        {QUICK_COMMANDS.map((cmd) => (
          <button
            key={cmd}
            type="button"
            onClick={() => sendCommand(cmd)}
            className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-800 hover:bg-indigo-600 text-slate-200 border border-slate-700 transition-colors"
          >
            {cmd}
          </button>
        ))}
      </div>

      <div className="h-[420px] overflow-y-auto p-4 font-mono text-xs space-y-1.5 leading-relaxed">
        {lines.map((line) => (
          <pre
            key={line.id}
            className={`whitespace-pre-wrap break-words font-mono ${
              line.kind === 'banner'
                ? 'text-indigo-300 border-l-2 border-indigo-500 pl-2 py-0.5'
                : line.kind === 'cmd'
                  ? 'text-emerald-300 font-bold pt-1'
                  : line.kind === 'err'
                    ? 'text-rose-300'
                    : 'text-slate-200'
            }`}
          >
            {line.text}
          </pre>
        ))}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendCommand(input);
        }}
        className="flex items-center gap-2 px-3 py-2.5 border-t border-slate-800 bg-slate-900"
      >
        <span className="text-xs font-mono text-emerald-400 shrink-0">{cwd} $</span>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder='Type safe command (e.g. "help", "ps", "ls", "uptime")...'
          className="flex-1 bg-transparent text-xs font-mono text-white placeholder-slate-500 focus:outline-none"
          autoComplete="off"
          spellCheck={false}
        />
        <button
          type="submit"
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-mono font-semibold"
        >
          <CornerDownLeft className="w-3 h-3" />
          Run
        </button>
      </form>
    </div>
  );
};
