import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HttpClient, makeTokenizer } from '../lib/index.js';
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
    expect(server.requests).toEqual([{ method: 'HEAD', path: '/file', range: undefined }]);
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
    expect(redirected).toEqual([{ method: 'HEAD', path: '/redirect', range: undefined }]);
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
      ['HEAD', undefined],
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
    expect(server.requests).toEqual([{ method: 'HEAD', path: '/missing', range: undefined }]);
  });

  it('should not take an error response announcing range support as the file', async () => {
    await expect(makeTokenizer(server.url('/head-status/403'))).rejects.toThrow('Unexpected HTTP response status=403');
    expect(server.requestsWith('GET')).toHaveLength(0);
  });

  it.each([405, 501])('should fall back to a range request, when HEAD is answered with %i', async status => {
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
