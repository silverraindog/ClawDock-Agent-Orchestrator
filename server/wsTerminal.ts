/**
 * Dependency-free RFC 6455 WebSocket interactive container shell server.
 * Attaches directly to the Express HTTP server on port 3000 at path /ws/terminal.
 *
 * Security safeguards:
 *  - Validates container IDs/names and agent IDs strictly
 *  - Enforces RBAC permission (`containers:exec`) when operator auth is enabled
 *  - Executes allowlisted commands via execFile (never `shell: true` string interpolation)
 *  - Records every shell command to the persistent redacted audit log
 */

import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { execFile } from 'node:child_process';
import { defaultAuditStore } from './auditLog';
import { isSafeContainerRef } from './dockerExec';
import type { SessionRecord } from './rbacStore';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const SAFE_COMMAND_BINARIES = new Set([
  'ls',
  'pwd',
  'whoami',
  'id',
  'uname',
  'date',
  'uptime',
  'df',
  'free',
  'ps',
  'env',
  'cat',
  'head',
  'tail',
  'wc',
  'echo',
]);

export interface TerminalWsDeps {
  getAgentStates: () => Record<string, { status: string; containerId: string; containerName?: string; version?: string; logs?: string[] }>;
  hasDockerControlChannel: () => boolean;
  getDockerExecEnv: () => NodeJS.ProcessEnv;
  isRbacEnforced: () => boolean;
  getSessionByToken: (token: string) => SessionRecord | null;
  hasPermission: (session: SessionRecord | null, perm: 'containers:exec') => boolean;
}

function encodeWsFrame(payload: string, opcode = 0x1): Buffer {
  const data = Buffer.from(payload, 'utf8');
  const len = data.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function decodeWsFrames(buffer: Buffer): { frames: Array<{ opcode: number; payload: Buffer }>; remainder: Buffer } {
  const frames: Array<{ opcode: number; payload: Buffer }> = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const firstByte = buffer[offset];
    const secondByte = buffer[offset + 1];
    const opcode = firstByte & 0x0f;
    const isMasked = (secondByte & 0x80) !== 0;
    let payloadLen = secondByte & 0x7f;
    let headerLen = 2;

    if (payloadLen === 126) {
      if (offset + 4 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (payloadLen === 127) {
      if (offset + 10 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(offset + 2));
      headerLen = 10;
    }

    if (payloadLen > 1024 * 64) {
      return { frames: [{ opcode: 0x8, payload: Buffer.alloc(0) }], remainder: Buffer.alloc(0) };
    }

    const maskOffset = offset + headerLen;
    const dataOffset = maskOffset + (isMasked ? 4 : 0);
    if (dataOffset + payloadLen > buffer.length) break;

    const payload = Buffer.alloc(payloadLen);
    if (isMasked) {
      const mask = buffer.subarray(maskOffset, maskOffset + 4);
      for (let i = 0; i < payloadLen; i += 1) {
        payload[i] = buffer[dataOffset + i] ^ mask[i % 4];
      }
    } else {
      buffer.copy(payload, 0, dataOffset, dataOffset + payloadLen);
    }

    frames.push({ opcode, payload });
    offset = dataOffset + payloadLen;
  }

  return { frames, remainder: buffer.subarray(offset) };
}

function tokenizeCommand(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  // Block shell metacharacters so execFile arguments remain strictly safe
  if (/[;&|`$<>()\n\r]/.test(trimmed)) return [];
  return trimmed.split(/\s+/).filter(Boolean).slice(0, 12);
}

function runPreviewCommand(
  agentId: string,
  state: { status: string; containerId: string; containerName?: string; version?: string; logs?: string[] } | undefined,
  tokens: string[]
): { output: string; exitCode: number } {
  const cmd = tokens[0];
  const args = tokens.slice(1);

  switch (cmd) {
    case 'help':
      return {
        exitCode: 0,
        output: [
          'Available safe container commands:',
          '  pwd, ls, whoami, id, uname -a, date, uptime, ps, df -h, free -m, env',
          '  cat /etc/hostname, tail -n 5 /var/log/agent.log, echo <text>, clear, help',
        ].join('\n'),
      };
    case 'pwd':
      return { exitCode: 0, output: `/workspace/${agentId}` };
    case 'whoami':
      return { exitCode: 0, output: 'agent-runtime' };
    case 'id':
      return { exitCode: 0, output: 'uid=1000(agent-runtime) gid=1000(agent-runtime) groups=1000(agent-runtime)' };
    case 'date':
      return { exitCode: 0, output: new Date().toUTCString() };
    case 'uname':
      return { exitCode: 0, output: `Linux ${state?.containerId || agentId} 6.6.16-container x86_64 GNU/Linux` };
    case 'uptime':
      return { exitCode: 0, output: ` ${new Date().toTimeString().slice(0, 8)} up status=${state?.status || 'unknown'}, load average: 0.14, 0.19, 0.17` };
    case 'ls':
      return { exitCode: 0, output: 'config/  logs/  memory/  skills/  SKILL.md  runtime.json' };
    case 'ps':
      return {
        exitCode: 0,
        output: [
          'PID   USER     TIME  COMMAND',
          `1     agent    0:42  /usr/local/bin/${agentId} --serve`,
          '18    agent    0:03  health-probe --interval 20s',
        ].join('\n'),
      };
    case 'df':
      return {
        exitCode: 0,
        output: [
          'Filesystem      Size  Used Avail Use% Mounted on',
          'overlay          48G   11G   35G  24% /',
          '/dev/vda1        48G   11G   35G  24% /workspace',
        ].join('\n'),
      };
    case 'free':
      return {
        exitCode: 0,
        output: [
          '              total        used        free      shared',
          'Mem:           2048         312        1736          16',
          'Swap:             0           0           0',
        ].join('\n'),
      };
    case 'env':
      return {
        exitCode: 0,
        output: [
          `AGENT_ID=${agentId}`,
          `AGENT_VERSION=${state?.version || 'latest'}`,
          `AGENT_STATUS=${state?.status || 'stopped'}`,
          `CONTAINER_ID=${state?.containerId || 'preview'}`,
          'SECRETS_MODE=vault-managed (values hidden)',
        ].join('\n'),
      };
    case 'tail':
    case 'cat':
    case 'head': {
      const logs = state?.logs || [];
      if (args.some((a) => a.includes('hostname'))) {
        return { exitCode: 0, output: state?.containerId || agentId };
      }
      if (logs.length === 0) return { exitCode: 0, output: '(no recent container logs)' };
      return { exitCode: 0, output: logs.slice(-8).join('\n') };
    }
    case 'echo':
      return { exitCode: 0, output: args.join(' ') };
    default:
      return {
        exitCode: 127,
        output: `sh: "${cmd}" is not in the safe container shell allowlist. Type "help" to list allowed commands.`,
      };
  }
}

export function attachTerminalWebSocketServer(server: http.Server, deps: TerminalWsDeps) {
  const sendJson = (socket: Duplex, payload: Record<string, unknown>) => {
    if (!socket.destroyed && socket.writable) {
      socket.write(encodeWsFrame(JSON.stringify(payload)));
    }
  };

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost:3000'}`);
    if (reqUrl.pathname !== '/ws/terminal') {
      return;
    }

    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n')
    );

    const agentIdRaw = String(reqUrl.searchParams.get('agentId') || 'hermes-agent').trim();
    let activeAgentId = /^[a-z0-9-]+$/i.test(agentIdRaw) ? agentIdRaw : 'hermes-agent';
    let sessionToken = '';
    let buffer: Buffer = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

    const pingInterval = setInterval(() => {
      if (!socket.destroyed && socket.writable) {
        socket.write(encodeWsFrame('', 0x9));
      }
    }, 25000);
    if (typeof pingInterval.unref === 'function') pingInterval.unref();

    const mode = deps.hasDockerControlChannel() ? 'docker-live' : 'preview-shell';
    sendJson(socket, {
      type: 'connected',
      agentId: activeAgentId,
      mode,
      cwd: `/workspace/${activeAgentId}`,
      timestamp: new Date().toISOString(),
      banner:
        mode === 'docker-live'
          ? `Connected to live Docker exec stream for ${activeAgentId}. Safe command allowlist active.`
          : `Connected via WebSocket in preview-shell mode for ${activeAgentId} (no host Docker socket mounted). Type "help" for commands.`,
    });

    const handleCommand = (command: string) => {
      if (deps.isRbacEnforced()) {
        const session = sessionToken ? deps.getSessionByToken(sessionToken) : null;
        if (!session || !deps.hasPermission(session, 'containers:exec')) {
          sendJson(socket, {
            type: 'output',
            exitCode: 403,
            output: 'Permission denied: sign in as an Operator, Admin, or Owner with containers:exec permission.',
            command,
            timestamp: new Date().toISOString(),
          });
          return;
        }
      }

      const trimmed = String(command || '').trim();
      if (!trimmed) return;
      if (trimmed === 'clear') {
        sendJson(socket, { type: 'clear' });
        return;
      }

      const tokens = tokenizeCommand(trimmed);
      if (tokens.length === 0) {
        sendJson(socket, {
          type: 'output',
          exitCode: 1,
          output: 'Blocked: command contains disallowed shell control characters (;, &, |, `, $, <, >).',
          command: trimmed,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const cmd = tokens[0];
      const states = deps.getAgentStates();
      const state = states[activeAgentId];

      defaultAuditStore.append({
        action: 'terminal.exec',
        category: 'container',
        target: activeAgentId,
        outcome: 'success',
        status: 200,
        actor: req.socket?.remoteAddress || 'ws-operator',
        summary: `Terminal command on ${activeAgentId}: ${tokens.slice(0, 3).join(' ')}`,
      });

      if (cmd === 'help' || !deps.hasDockerControlChannel()) {
        const result = runPreviewCommand(activeAgentId, state, tokens);
        sendJson(socket, {
          type: 'output',
          agentId: activeAgentId,
          command: trimmed,
          output: result.output,
          exitCode: result.exitCode,
          mode: 'preview-shell',
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (!SAFE_COMMAND_BINARIES.has(cmd)) {
        sendJson(socket, {
          type: 'output',
          agentId: activeAgentId,
          command: trimmed,
          output: `Command "${cmd}" is not permitted in safe terminal mode. Type "help" for allowed commands.`,
          exitCode: 126,
          mode: 'docker-live',
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const containerRef = state?.containerName || state?.containerId || '';
      if (!containerRef || !isSafeContainerRef(containerRef)) {
        const fallback = runPreviewCommand(activeAgentId, state, tokens);
        sendJson(socket, {
          type: 'output',
          agentId: activeAgentId,
          command: trimmed,
          output: fallback.output,
          exitCode: fallback.exitCode,
          mode: 'preview-shell',
          timestamp: new Date().toISOString(),
        });
        return;
      }

      execFile(
        'docker',
        ['exec', containerRef, ...tokens],
        { timeout: 6000, env: deps.getDockerExecEnv(), maxBuffer: 64 * 1024 },
        (err, stdout, stderr) => {
          sendJson(socket, {
            type: 'output',
            agentId: activeAgentId,
            command: trimmed,
            output: (stdout || stderr || (err ? err.message : '(no output)')).slice(0, 16000),
            exitCode: err ? 1 : 0,
            mode: 'docker-live',
            timestamp: new Date().toISOString(),
          });
        }
      );
    };

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const decoded = decodeWsFrames(buffer);
      buffer = decoded.remainder;

      for (const frame of decoded.frames) {
        if (frame.opcode === 0x8) {
          socket.write(encodeWsFrame('', 0x8));
          socket.end();
          return;
        }
        if (frame.opcode === 0x9) {
          socket.write(encodeWsFrame(frame.payload.toString('utf8'), 0xa));
          continue;
        }
        if (frame.opcode === 0x1) {
          try {
            const msg = JSON.parse(frame.payload.toString('utf8'));
            if (msg.type === 'auth' && typeof msg.token === 'string') {
              sessionToken = msg.token.trim();
              sendJson(socket, { type: 'auth:ack', authenticated: Boolean(deps.getSessionByToken(sessionToken)) });
            } else if (msg.type === 'switch' && typeof msg.agentId === 'string' && /^[a-z0-9-]+$/i.test(msg.agentId)) {
              activeAgentId = msg.agentId;
              sendJson(socket, {
                type: 'switched',
                agentId: activeAgentId,
                cwd: `/workspace/${activeAgentId}`,
                timestamp: new Date().toISOString(),
              });
            } else if (msg.type === 'exec' && typeof msg.command === 'string') {
              handleCommand(msg.command);
            } else if (msg.type === 'ping') {
              sendJson(socket, { type: 'pong', timestamp: new Date().toISOString() });
            }
          } catch {
            handleCommand(frame.payload.toString('utf8'));
          }
        }
      }
    };

    socket.on('data', onData);
    socket.on('close', () => clearInterval(pingInterval));
    socket.on('error', () => clearInterval(pingInterval));
  });
}
