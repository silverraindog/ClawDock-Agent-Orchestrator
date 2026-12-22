import { describe, it, expect } from 'vitest';
import { ServerRequestLog, RequestLogsTable, filterRequestLogs, getMethodBadgeClass, getStatusCategory } from '../components/RequestLogsTable';

describe('RequestLogsTable exports and utilities', () => {
  const sampleLogs: ServerRequestLog[] = [
    {
      id: 'req-1',
      timestamp: '12:00:00 PM',
      method: 'GET',
      url: '/api/diagnostics',
      pathname: '/api/diagnostics',
      status: 200,
      durationMs: 14,
    },
    {
      id: 'req-2',
      timestamp: '12:01:00 PM',
      method: 'POST',
      url: '/api/persistence/commit',
      pathname: '/api/persistence/commit',
      status: 405,
      durationMs: 42,
    },
    {
      id: 'req-3',
      timestamp: '12:02:00 PM',
      method: 'DELETE',
      url: '/api/agents/openclaw',
      pathname: '/api/agents/openclaw',
      status: 500,
      durationMs: 112,
    },
  ];

  it('exports ServerRequestLog and RequestLogsTable correctly', () => {
    expect(typeof RequestLogsTable).toBe('function');
    const log: ServerRequestLog = sampleLogs[0];
    expect(log.method).toBe('GET');
    expect(log.status).toBe(200);
  });

  it('filters logs by query and status correctly', () => {
    const errorLogs = filterRequestLogs(sampleLogs, '', 'errors');
    expect(errorLogs.length).toBe(2);

    const successLogs = filterRequestLogs(sampleLogs, '', 'success');
    expect(successLogs.length).toBe(1);

    const searchLogs = filterRequestLogs(sampleLogs, 'commit', 'all');
    expect(searchLogs.length).toBe(1);
    expect(searchLogs[0].id).toBe('req-2');
  });

  it('classifies HTTP method badges and status categories correctly', () => {
    expect(getMethodBadgeClass('GET')).toContain('emerald');
    expect(getMethodBadgeClass('POST')).toContain('blue');
    expect(getMethodBadgeClass('DELETE')).toContain('rose');

    expect(getStatusCategory(200)).toBe('success');
    expect(getStatusCategory(404)).toBe('warning');
    expect(getStatusCategory(500)).toBe('error');
  });
});
