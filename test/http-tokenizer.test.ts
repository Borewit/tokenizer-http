import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpClient, type HttpFetch, makeTokenizer } from '../lib/index.js';
import { RangeServer } from './range-server.js';

const fileSize = 100_000;
const fileData = Uint8Array.from({ length: fileSize }, (_, index) => index % 251);

const server = new RangeServer(fileData, 'audio/mpeg');

async function read(tokenizer: Awaited<ReturnType<typeof makeTokenizer>>, position: number, length: number) {
  const buffer = new Uint8Array(length);
  await tokenizer.readBuffer(buffer, { position });
  return buffer;
}

beforeAll(async () => {
  await server.start();
});

afterAll(async () => {
  await server.stop();
});

beforeEach(() => {
  server.requests.length = 0;
});

describe('makeTokenizer', () => {
  it('should determine the file information with a HEAD request', async () => {
    const tokenizer = await makeTokenizer(server.url('/file'));

    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(tokenizer.fileInfo.mimeType).toBe('audio/mpeg');
    expect(server.requests).toEqual([{ method: 'HEAD', path: '/file', range: 'bytes=0-' }]);
  });

  it('should determine the file information with a range request, when avoiding HEAD requests', async () => {
    const tokenizer = await makeTokenizer(server.url('/file'), { avoidHeadRequests: true });

    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(server.requestsWith('HEAD')).toHaveLength(0);
    expect(server.requestsWith('GET')).toHaveLength(1);
    expect(server.requests[0].range).toBe('bytes=0-4095');
  });

  it('should read data from different positions using range requests', async () => {
    const tokenizer = await makeTokenizer(server.url('/file'));

    for (const [position, length] of [
      [0, 16],
      [50_000, 2_000],
      [fileSize - 10, 10]
    ]) {
      expect(await read(tokenizer, position, length)).toEqual(fileData.subarray(position, position + length));
    }

    const getRequests = server.requestsWith('GET');
    expect(getRequests.length).toBeGreaterThan(0);
    for (const request of getRequests) {
      expect(request.range).toMatch(/^bytes=\d+-\d+$/);
    }
  });

  it('should provide a random-access tokenizer', async () => {
    const tokenizer = await makeTokenizer(server.url('/file'));

    expect(tokenizer.supportsRandomAccess()).toBe(true);
    tokenizer.setPosition(50_000);
    const buffer = new Uint8Array(16);
    await tokenizer.readBuffer(buffer);
    expect(buffer).toEqual(fileData.subarray(50_000, 50_016));
    expect(tokenizer.position).toBe(50_016);
  });

  it('should not download data which is not read', async () => {
    const tokenizer = await makeTokenizer(server.url('/file'));

    await read(tokenizer, fileSize - 10, 10);

    const requested = server.requestsWith('GET').map(request => {
      const [first, last] = (request.range as string).replace('bytes=', '').split('-').map(Number);
      return last - first + 1;
    });
    expect(requested.reduce((total, length) => total + length, 0)).toBeLessThan(fileSize / 10);
  });

  it('should follow a redirect for every request by default', async () => {
    const tokenizer = await makeTokenizer(server.url('/redirect'));

    expect(await read(tokenizer, 1_000, 100)).toEqual(fileData.subarray(1_000, 1_100));
    expect(await read(tokenizer, 60_000, 100)).toEqual(fileData.subarray(60_000, 60_100));

    const redirected = server.requests.filter(request => request.path === '/redirect');
    expect(redirected.length).toBe(server.requests.length / 2);
  });

  it('should request the resolved URL directly with `resolveUrl`', async () => {
    const tokenizer = await makeTokenizer(server.url('/redirect'), undefined, { resolveUrl: true });

    expect(await read(tokenizer, 1_000, 100)).toEqual(fileData.subarray(1_000, 1_100));
    expect(await read(tokenizer, 60_000, 100)).toEqual(fileData.subarray(60_000, 60_100));

    const redirected = server.requests.filter(request => request.path === '/redirect');
    expect(redirected).toEqual([{ method: 'HEAD', path: '/redirect', range: 'bytes=0-' }]);
    expect(server.requestsWith('GET').length).toBeGreaterThan(0);
  });

  it('should reject a server which does not support range requests', async () => {
    await expect(makeTokenizer(server.url('/no-range'))).rejects.toThrow('Failed to resolve content range (file size)');
  });

  it('should ask for a range, when HEAD is answered without `Accept-Ranges`', async () => {
    const tokenizer = await makeTokenizer(server.url('/no-accept-ranges'));

    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(tokenizer.fileInfo.mimeType).toBe('audio/mpeg');
    expect(server.requests.map(({ method, range }) => [method, range])).toEqual([
      ['HEAD', 'bytes=0-'],
      ['GET', 'bytes=0-4095']
    ]);
    expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.subarray(50_000, 50_016));
  });

  it.each(['/no-accept-ranges', '/accept-ranges-none'])(
    'should take a partial response as proof of range support (%s)',
    async path => {
      const tokenizer = await makeTokenizer(server.url(path), { avoidHeadRequests: true });

      expect(tokenizer.fileInfo.size).toBe(fileSize);
      expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.subarray(50_000, 50_016));
    }
  );

  it.each(['/accept-ranges-none', '/accept-ranges-none-twice'])(
    'should reject without asking for a range, when HEAD is answered with `Accept-Ranges: none` (%s)',
    async path => {
      await expect(makeTokenizer(server.url(path))).rejects.toThrow('Server does not accept partial requests');
      expect(server.requestsWith('GET')).toHaveLength(0);
    }
  );

  it.each(['bytes', 'bytes, bytes'])(
    'should ask for a range, when HEAD is answered with `Accept-Ranges: %s` and without a size',
    async acceptRanges => {
      const tokenizer = await makeTokenizer(server.url(`/head-without-size/${encodeURIComponent(acceptRanges)}`));

      expect(tokenizer.fileInfo.size).toBe(fileSize);
      expect(server.requests.map(({ method }) => method)).toEqual(['HEAD', 'GET']);
      expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.subarray(50_000, 50_016));
    }
  );

  it('should not ask for a range, when HEAD is answered with `Accept-Ranges: none` and without a size', async () => {
    await expect(makeTokenizer(server.url('/head-without-size/none'))).rejects.toThrow(
      'Could not determine file-size from HTTP response'
    );
    expect(server.requestsWith('GET')).toHaveLength(0);
  });

  it('should not ask for a range, when HEAD is answered with `Accept-Ranges: bytes` twice', async () => {
    const tokenizer = await makeTokenizer(server.url('/accept-ranges-bytes-twice'));

    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(server.requests.map(({ method }) => method)).toEqual(['HEAD']);
    expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.subarray(50_000, 50_016));
  });

  it('should not send a request, when the abort signal is already aborted', async () => {
    await expect(makeTokenizer(server.url('/file'), { abortSignal: AbortSignal.abort() })).rejects.toThrow(
      'This operation was aborted'
    );
    expect(server.requests).toHaveLength(0);
  });

  it('should reject a read after the abort signal is fired', async () => {
    const abortController = new AbortController();
    const tokenizer = await makeTokenizer(server.url('/file'), { abortSignal: abortController.signal });
    expect(await read(tokenizer, 0, 16)).toEqual(fileData.subarray(0, 16));

    abortController.abort();

    await expect(read(tokenizer, 50_000, 16)).rejects.toThrow('This operation was aborted');
    expect(server.requestsWith('GET')).toHaveLength(1);
  });

  it('should reject a read, when the server ignores the requested range', async () => {
    const tokenizer = await makeTokenizer(server.url('/ignored-range'));

    await expect(read(tokenizer, 50_000, 16)).rejects.toThrow(
      'Server did not respond with the requested range, HTTP status=200'
    );
  });

  it('should reject a server ignoring the range of the initial request', async () => {
    await expect(makeTokenizer(server.url('/ignored-range'), { avoidHeadRequests: true })).rejects.toThrow(
      'Failed to resolve content range (file size)'
    );
  });

  it('should reject a response with an error status', async () => {
    await expect(makeTokenizer(server.url('/missing'), { avoidHeadRequests: true })).rejects.toThrow(
      'Unexpected HTTP response status=404'
    );
  });

  it('should reject a HEAD response with an error status', async () => {
    await expect(makeTokenizer(server.url('/missing'))).rejects.toThrow('Unexpected HTTP response status=404');
    expect(server.requests).toEqual([{ method: 'HEAD', path: '/missing', range: 'bytes=0-' }]);
  });

  it('should not take an error response announcing range support as the file', async () => {
    await expect(makeTokenizer(server.url('/head-status/403'))).rejects.toThrow('Unexpected HTTP response status=403');
    expect(server.requestsWith('GET')).toHaveLength(0);
  });

  it.each([405, 416, 501])('should fall back to a range request, when HEAD is answered with %i', async status => {
    const tokenizer = await makeTokenizer(server.url(`/head-status/${status}`));

    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(server.requestsWith('HEAD')).toHaveLength(1);
    expect(server.requestsWith('GET')).toHaveLength(1);
    expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.subarray(50_000, 50_016));
  });

  it('should send credentials added by a custom `fetch`', async () => {
    await expect(makeTokenizer(server.url('/protected'))).rejects.toThrow('Unexpected HTTP response status=401');
    server.requests.length = 0;

    const tokenizer = await makeTokenizer(server.url('/protected'), undefined, {
      fetch: (url, init) => fetch(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer secret' } })
    });

    expect(await read(tokenizer, 50_000, 100)).toEqual(fileData.subarray(50_000, 50_100));
    expect(server.requests.map(({ method, authorization }) => [method, authorization])).toEqual([
      ['HEAD', 'Bearer secret'],
      ['GET', 'Bearer secret']
    ]);
    expect(server.requests[1].range).toMatch(/^bytes=50000-/);
  });

  it('should abort a request sent by a custom `fetch`', async () => {
    const abortController = new AbortController();
    const tokenizer = await makeTokenizer(
      server.url('/file'),
      { abortSignal: abortController.signal },
      { fetch: (url, init) => fetch(url, init) }
    );
    const pending = read(tokenizer, 50_000, 16);
    abortController.abort();
    await expect(pending).rejects.toThrow('This operation was aborted');
  });
});

describe('file size provided by HEAD', () => {
  it.each(['/no-content-range', '/unknown-size'])('should complete a partial response (%s)', async path => {
    const tokenizer = await makeTokenizer(server.url(path));

    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.slice(50_000, 50_016));
    expect(await read(tokenizer, fileSize - 16, 16)).toEqual(fileData.slice(-16));
  });

  /** As a browser does for a server of another origin which does not expose the header */
  const hideContentRange: HttpFetch = async (url, init) => {
    const response = await fetch(url, init);
    const headers = new Headers(response.headers);
    headers.delete('Content-Range');
    return new Response(response.body, { status: response.status, headers });
  };

  it('should be confirmed when it is the length of a range', async () => {
    const tokenizer = await makeTokenizer(server.url('/partial-head'), undefined, { fetch: hideContentRange });

    expect(await read(tokenizer, fileSize - 16, 16)).toEqual(fileData.slice(-16));
    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(server.requests.map(({ method, range }) => [method, range])).toEqual([
      ['HEAD', 'bytes=0-'],
      ['HEAD', undefined],
      ['GET', `bytes=${fileSize - 16}-${fileSize - 1}`]
    ]);
  });

  it('should be taken from a range request, when HEAD fails', async () => {
    const failHead: HttpFetch = (url, init) =>
      init.method === 'HEAD' ? Promise.reject(new TypeError('Failed to fetch')) : fetch(url, init);
    const tokenizer = await makeTokenizer(server.url('/file'), undefined, { fetch: failHead });

    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.slice(50_000, 50_016));
  });

  it('should not hide an error thrown by a custom `fetch`', async () => {
    const send = vi.fn<HttpFetch>().mockRejectedValue(new Error('Not signed in'));
    await expect(makeTokenizer(server.url('/file'), undefined, { fetch: send })).rejects.toThrow('Not signed in');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('should be confirmed by the file size provided, without another HEAD request', async () => {
    const config = { fetch: hideContentRange, fileSize };
    const tokenizer = await makeTokenizer(server.url('/partial-head'), undefined, config);

    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(server.requests.map(({ method }) => method)).toEqual(['HEAD']);
  });

  describe('when the second HEAD request does not confirm it', () => {
    const url = 'https://example.com/track.mp3';
    const partial = () => new Response(null, { status: 206, headers: { 'Content-Length': '1000' } });

    it.each<[string, () => Promise<Response>]>([
      [
        'compressed',
        async () => new Response(null, { headers: { 'Content-Encoding': 'gzip', 'Content-Length': '1000' } })
      ],
      ['failed', () => Promise.reject(new TypeError('Failed to fetch'))]
    ])('should be unknown (%s)', async (_, confirm) => {
      const send = vi.fn<HttpFetch>().mockResolvedValueOnce(partial()).mockImplementationOnce(confirm);

      expect(await new HttpClient(url, { fetch: send }).getHeadInfo()).toMatchObject({
        size: 0,
        acceptPartialRequests: false
      });
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('should reject when aborted', async () => {
      const send = vi.fn<HttpFetch>().mockResolvedValueOnce(partial());
      const client = new HttpClient(url, { fetch: send });
      send.mockImplementationOnce(async (_, { signal }) => {
        client.abort();
        throw signal.reason;
      });

      await expect(client.getHeadInfo()).rejects.toMatchObject({ name: 'AbortError' });
    });
  });

  it('should not be the length of a part of the file', async () => {
    const url = server.url('/capped-head');
    expect((await makeTokenizer(url)).fileInfo.size).toBe(fileSize);
    await expect(makeTokenizer(url, undefined, { fetch: hideContentRange })).rejects.toThrow(
      'Failed to resolve content range'
    );

    const tokenizer = await makeTokenizer(url, undefined, { fetch: hideContentRange, fileSize });
    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.slice(50_000, 50_016));
  });

  it('should not be the size of a compressed file, when range support is ruled out', async () => {
    const client = new HttpClient(server.url('/compressed-none'));
    await expect(client.getHeadInfo()).rejects.toThrow('Could not determine file-size from HTTP response');
    expect(server.requestsWith('GET')).toHaveLength(0);
  });

  it.each([
    ['compressed', { 'Content-Encoding': 'gzip' }],
    ['different', {}]
  ])('should be replaced by the file size provided, when range support is ruled out (%s)', async (_, headers) => {
    const send = vi
      .fn<HttpFetch>()
      .mockResolvedValue(
        new Response(null, { headers: { 'Accept-Ranges': 'none', 'Content-Length': '5000', ...headers } })
      );
    const client = new HttpClient('https://example.com/track.mp3', { fetch: send, fileSize });

    expect(await client.getHeadInfo()).toMatchObject({ size: fileSize, acceptPartialRequests: false });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(['/compressible', '/partial-head', '/capped-head'])(
    'should be the uncompressed size, without another request (%s)',
    async path => {
      const tokenizer = await makeTokenizer(server.url(path));

      expect(tokenizer.fileInfo.size).toBe(fileSize);
      expect(tokenizer.fileInfo.mimeType).toBe('audio/mpeg');
      expect(await read(tokenizer, fileSize - 16, 16)).toEqual(fileData.slice(-16));
      expect(server.requests.map(({ method }) => method)).toEqual(['HEAD', 'GET']);
    }
  );

  it('should not be used when the file is compressed anyway', async () => {
    const url = server.url('/compressed-head');
    await expect(makeTokenizer(url)).rejects.toThrow('Failed to resolve content range');

    const tokenizer = await makeTokenizer(url, undefined, { fileSize });
    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.slice(50_000, 50_016));
  });
});

describe('file size provided by the caller', () => {
  const avoidHead = { avoidHeadRequests: true };

  it.each(['/no-content-range', '/unknown-size'])(
    'should be used when the server does not provide it (%s)',
    async path => {
      const tokenizer = await makeTokenizer(server.url(path), avoidHead, { fileSize });

      expect(tokenizer.fileInfo.size).toBe(fileSize);
      expect(await read(tokenizer, 0, 16)).toEqual(fileData.slice(0, 16));
      expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.slice(50_000, 50_016));
      // Shorter than the minimum chunk size
      expect(await read(tokenizer, fileSize - 16, 16)).toEqual(fileData.slice(-16));
      expect(server.requests.map(({ range }) => range)).toEqual([
        'bytes=0-4095',
        'bytes=50000-51023',
        `bytes=${fileSize - 16}-${fileSize - 1}`
      ]);
    }
  );

  it.each([['/no-content-range'], ['/unknown-size']])('should be required for %s', async path => {
    await expect(makeTokenizer(server.url(path), avoidHead)).rejects.toThrow();
  });

  it('should be used after a redirect', async () => {
    const url = server.url('/redirect-no-content-range');
    const tokenizer = await makeTokenizer(url, avoidHead, { fileSize, resolveUrl: true });

    expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.slice(50_000, 50_016));
    expect(server.requests.map(({ path }) => path)).toEqual([
      '/redirect-no-content-range',
      '/no-content-range',
      '/no-content-range'
    ]);
  });

  it('should not replace the size provided by the server', async () => {
    const tokenizer = await makeTokenizer(server.url('/file'), avoidHead, { fileSize: 10 });
    expect(tokenizer.fileInfo.size).toBe(fileSize);
  });

  it('should be preferred over the size provided by HEAD, unless `Content-Range` proves it wrong', async () => {
    const tokenizer = await makeTokenizer(server.url('/file'), undefined, { fileSize: 10 });
    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(await read(tokenizer, 50_000, 16)).toEqual(fileData.slice(50_000, 50_016));

    await expect(makeTokenizer(server.url('/no-content-range'), undefined, { fileSize: 10 })).rejects.toThrow(
      'does not fit the file size of 10 bytes'
    );
  });

  it('should be used for a partial response of unknown length', async () => {
    const url = server.url('/no-content-range-chunked');
    const tokenizer = await makeTokenizer(url, avoidHead, { fileSize });
    expect(tokenizer.fileInfo.size).toBe(fileSize);
    expect(await read(tokenizer, 0, 16)).toEqual(fileData.slice(0, 16));
    expect(await read(tokenizer, fileSize - 16, 16)).toEqual(fileData.slice(-16));

    // The last byte is unknown until the body is read
    const response = await new HttpClient(url, { fileSize: fileSize + 100 }).getResponse('GET', [99_992, 100_007]);
    expect(response.contentRange).toEqual({ firstBytePosition: 99_992, instanceLength: fileSize + 100 });
    expect(await response.arrayBuffer()).toHaveLength(8);
  });

  it('should not accept a server ignoring the requested range', async () => {
    await expect(makeTokenizer(server.url('/no-range'), avoidHead, { fileSize })).rejects.toThrow(
      'Failed to resolve content range (file size)'
    );
  });

  it.each(['/no-content-range', '/unknown-size'])(
    'should be rejected when it is smaller than the partial response (%s)',
    async path => {
      await expect(makeTokenizer(server.url(path), avoidHead, { fileSize: 1000 })).rejects.toThrow(
        'Partial response up to byte 4095 does not fit the file size of 1000 bytes'
      );
    }
  );

  it('should not accept the whole file as a partial response of unknown length', async () => {
    const tokenizer = await makeTokenizer('https://example.com/file', avoidHead, {
      fileSize,
      fetch: async (_url, init) => {
        const [first, last] = init.headers.Range.replace('bytes=', '').split('-').map(Number);
        return new Response(first === 0 ? fileData.slice(first, last + 1) : fileData, { status: 206 });
      }
    });
    await expect(read(tokenizer, 50_000, 16)).rejects.toThrow(
      `Partial response of ${fileSize} bytes exceeds the range requested`
    );
  });

  it('should not accept a partial response longer than the range requested', async () => {
    const client = new HttpClient(server.url('/no-content-range'), {
      fileSize,
      fetch: (url, init) => fetch(url, { ...init, headers: { Range: 'bytes=0-99' } })
    });
    await expect(client.getResponse('GET', [0, 9])).rejects.toThrow(
      'Partial response of 100 bytes exceeds the range requested'
    );
  });

  it('should not return data beyond the end of the file, when it is too large', async () => {
    const tokenizer = await makeTokenizer(server.url('/no-content-range'), avoidHead, { fileSize: fileSize + 100 });
    await expect(read(tokenizer, fileSize - 8, 16)).rejects.toThrow('Range response did not provide bytes');
  });

  it.each([-1, 1.5, Number.NaN, '1000' as unknown as number])('should be a valid number, not %s', async size => {
    await expect(makeTokenizer(server.url('/file'), undefined, { fileSize: size })).rejects.toThrow(RangeError);
    expect(server.requests).toHaveLength(0);
  });
});

describe('HttpClient', () => {
  it('should get the complete file, when no range is given', async () => {
    const client = new HttpClient(server.url('/file'));

    const response = await client.getResponse('GET');

    expect(response.size).toBe(fileSize);
    expect(response.contentRange).toBeUndefined();
    expect(await response.arrayBuffer()).toEqual(fileData);
    expect(server.requests).toEqual([{ method: 'GET', path: '/file', range: undefined }]);
  });

  it('should get the requested range', async () => {
    const client = new HttpClient(server.url('/file'));

    const response = await client.getResponse('GET', [100, 199]);

    expect(response.contentRange).toEqual({ firstBytePosition: 100, lastBytePosition: 199, instanceLength: fileSize });
    expect(await response.arrayBuffer()).toEqual(fileData.subarray(100, 200));
  });

  it('should reject requests after `abort()`', async () => {
    const client = new HttpClient(server.url('/file'));

    client.abort();

    await expect(client.getResponse('GET', [0, 9])).rejects.toThrow();
    expect(server.requests).toHaveLength(0);
  });
});
