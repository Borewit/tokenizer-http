import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpClient, type HttpFetch } from '../lib/index.js';

const redirectedUrl = 'https://cdn.example.com/track.mp3';

/**
 * Replace `fetch` with a stub, responding as if the request was redirected to `redirectedUrl`.
 */
function stubFetch(status = 200): void {
  vi.stubGlobal('fetch', async () => {
    const response = new Response(null, {
      status,
      headers: { 'Accept-Ranges': 'bytes', 'Content-Length': '10', 'Content-Type': 'audio/mpeg' }
    });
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

  it.each([
    ['without a size', 200, 'Could not determine file-size from HTTP response'],
    ['with an error status', 404, 'Unexpected HTTP response status=404']
  ])('should release the body of a rejected response %s', async (_, status, message) => {
    const cancel = vi.fn();
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({ cancel }), { status }));
    const client = new HttpClient('https://example.com/track.mp3');
    await expect(client.getResponse('GET', [0, 3])).rejects.toThrow(message);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('should provide the URL and MIME-type when HEAD is answered without `Accept-Ranges`', async () => {
    vi.stubGlobal('fetch', async () => {
      const response = new Response(null, { headers: { 'Content-Length': '10', 'Content-Type': 'audio/mpeg' } });
      Object.defineProperty(response, 'url', { value: redirectedUrl });
      return response;
    });
    const client = new HttpClient('https://example.com/track.mp3');
    expect(await client.getHeadInfo()).toEqual({
      url: redirectedUrl,
      size: 0,
      mimeType: 'audio/mpeg',
      acceptPartialRequests: false
    });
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

  describe('custom `fetch`', () => {
    it('should send every request with the custom function', async () => {
      const globalFetch = vi.fn();
      vi.stubGlobal('fetch', globalFetch);
      const customFetch = vi.fn<HttpFetch>(
        async () => new Response('abcd', { status: 206, headers: { 'Content-Range': 'bytes 2-5/10' } })
      );
      const client = new HttpClient('https://example.com/track.mp3', { fetch: customFetch });
      await client.getHeadInfo();
      await client.getResponse('GET', [2, 5]);

      const signal = expect.any(AbortSignal);
      expect(customFetch.mock.calls).toEqual([
        ['https://example.com/track.mp3', { method: 'HEAD', headers: { Range: 'bytes=0-' }, signal }],
        ['https://example.com/track.mp3', { method: 'GET', headers: { Range: 'bytes=2-5' }, signal }]
      ]);
      expect(globalFetch).not.toHaveBeenCalled();
    });

    it('should call the custom function without `this`', async () => {
      let receiver: unknown = 'not called';
      const client = new HttpClient('https://example.com/track.mp3', {
        async fetch(this: unknown) {
          receiver = this;
          return new Response(null, { headers: { 'Content-Length': '10' } });
        }
      });
      await client.getHeadInfo();
      expect(receiver).toBeUndefined();
    });

    it('should use the global `fetch` when the option is `undefined`', async () => {
      stubFetch();
      const client = new HttpClient('https://example.com/track.mp3', { fetch: undefined });
      expect((await client.getHeadInfo()).size).toBe(10);
    });

    it('should pass the resolved URL to the custom function', async () => {
      const urls: string[] = [];
      const client = new HttpClient('https://example.com/track.mp3', {
        resolveUrl: true,
        fetch: async url => {
          urls.push(url);
          const response = new Response(null, { headers: { 'Content-Length': '10' } });
          Object.defineProperty(response, 'url', { value: redirectedUrl });
          return response;
        }
      });
      await client.getHeadInfo();
      await client.getResponse('GET');
      expect(urls).toEqual(['https://example.com/track.mp3', redirectedUrl]);
    });

    it.each(['HEAD', 'GET'])('should keep the resolved URL when a %s response has no URL', async method => {
      const urls: string[] = [];
      const client = new HttpClient('https://example.com/track.mp3', {
        resolveUrl: true,
        fetch: async url => {
          urls.push(url);
          const response = new Response(null, { headers: { 'Content-Length': '10' } });
          if (urls.length === 1) {
            Object.defineProperty(response, 'url', { value: redirectedUrl });
          }
          return response;
        }
      });
      await client.getResponse('GET');
      await (method === 'HEAD' ? client.getHeadInfo() : client.getResponse('GET'));
      expect(client.resolvedUrl).toBe(redirectedUrl);
      await client.getResponse('GET');
      expect(urls.at(-1)).toBe(redirectedUrl);
    });
  });
});
