import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpClient } from '../lib/index.js';

const redirectedUrl = 'https://cdn.example.com/track.mp3';

/**
 * Replace `fetch` with a stub, responding as if the request was redirected to `redirectedUrl`.
 */
function stubFetch(status = 200): void {
  vi.stubGlobal('fetch', async () => {
    const response = new Response(null, { status, headers: { 'Content-Length': '10', 'Content-Type': 'audio/mpeg' } });
    Object.defineProperty(response, 'url', { value: redirectedUrl });
    return response;
  });
}

describe('HttpClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should discard a response body without downloading it', async () => {
    let cancelled = false;
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      }
    });
    vi.stubGlobal('fetch', async () => new Response(body, { headers: { 'Content-Length': '10' } }));
    const client = new HttpClient('https://example.com/track.mp3');
    const response = await client.getResponse('GET', [0, 3]);
    await response.discardBody?.();
    expect(cancelled).toBe(true);
  });

  describe('configuration', () => {
    it('should resolve the URL when `resolveUrl` is enabled', async () => {
      stubFetch();
      const client = new HttpClient('https://example.com/track.mp3', { resolveUrl: true });
      await client.getHeadInfo();
      expect(client.resolvedUrl).toBe(redirectedUrl);
    });

    it.each([405, 501])('should resolve the URL when HEAD is answered with %i', async status => {
      stubFetch(status);
      const client = new HttpClient('https://example.com/track.mp3', { resolveUrl: true });
      await client.getHeadInfo();
      expect(client.resolvedUrl).toBe(redirectedUrl);
    });

    it('should not resolve the URL by default', async () => {
      stubFetch();
      const client = new HttpClient('https://example.com/track.mp3');
      await client.getHeadInfo();
      expect(client.resolvedUrl).toBeUndefined();
    });

    it('should not apply the options of one client to another client', async () => {
      stubFetch();
      new HttpClient('https://example.com/a.mp3', { resolveUrl: true });
      const client = new HttpClient('https://example.com/b.mp3');
      await client.getHeadInfo();
      expect(client.resolvedUrl).toBeUndefined();
    });
  });
});
