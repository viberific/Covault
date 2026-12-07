import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchWithTimeout, REQUEST_TIMEOUT_MS } from '../fetchWithTimeout';

/** A connection that never answers, but does notice being abandoned. */
function stalledFetch() {
  return vi.fn((_input: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }),
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a request on a connection that never answers', () => {
  it('gives up after the time limit, as an ordinary failed request', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', stalledFetch());

    const request = fetchWithTimeout('https://example.test/rest/v1/transactions');
    const failure = request.catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await failure).toMatchObject({ name: 'AbortError' });
  });

  it('is still waiting just before the limit', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', stalledFetch());

    let settled = false;
    fetchWithTimeout('https://example.test/x').catch(() => {}).finally(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
  });
});

describe('a request that answers', () => {
  it('returns the response unchanged', async () => {
    const response = new Response('[]', { status: 200 });
    vi.stubGlobal('fetch', vi.fn(async () => response));
    await expect(fetchWithTimeout('https://example.test/x')).resolves.toBe(response);
  });
});
