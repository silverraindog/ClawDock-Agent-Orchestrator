import { afterEach, expect, it, vi } from 'vitest';
import { initGlobalRequestInterceptor, registerBeforeRequestHook } from '../utils/requestInterceptorStore';

afterEach(() => vi.unstubAllGlobals());

it('does not expose launcher credentials to interception hooks or logs', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response('failure', { status: 500 }));
  const storage = { getItem: vi.fn().mockReturnValue(null), setItem: vi.fn(), removeItem: vi.fn() };
  const browser = { fetch: fetchMock, location: { origin: 'http://localhost' }, dispatchEvent: vi.fn() };
  vi.stubGlobal('window', browser);
  vi.stubGlobal('localStorage', storage);
  const hook = vi.fn();
  const unregister = registerBeforeRequestHook(hook);
  initGlobalRequestInterceptor();
  await browser.fetch('/api/picoclaw/launcher/auth/login', {
    method: 'POST', body: JSON.stringify({ password: 'secret' }),
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(hook).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
  unregister();
});
