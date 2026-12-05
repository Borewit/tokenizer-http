import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpClient } from '../lib/index.js';

const redirectedUrl = 'https://cdn.example.com/track.mp3';

/**
 * Replace `fetch` with a stub, responding as if the request was redirected to `redirectedUrl`.
 */
function stubFetch(): void {
  vi.stubGlobal('fetch', async () => {
    const response = new Response(null, { headers: { 'Content-Length': '10', 'Content-Type': 'audio/mpeg' } });
    Object.defineProperty(response, 'url', { value: redirectedUrl });
    return response;
  });
}

describe('HttpClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('configuration', () => {
    it('should resolve the URL when `resolveUrl` is enabled', async () => {
      stubFetch();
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
