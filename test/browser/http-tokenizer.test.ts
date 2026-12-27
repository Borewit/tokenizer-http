import { beforeEach, describe, expect, inject, it } from 'vitest';
import { type HttpFetch, makeTokenizer } from '../../lib/index.js';
import type { RecordedRequest } from '../range-server.js';
import { fileData } from './file-data.js';

const exposed = inject('exposed');
const hidden = inject('hidden');
const fileSize = fileData.length;
const avoidHead = { avoidHeadRequests: true };

/** Get the requests received by a server since the last call */
async function receivedBy(origin: string): Promise<RecordedRequest[]> {
  return (await fetch(`${origin}/requests`)).json();
}

async function expectContent(tokenizer: Awaited<ReturnType<typeof makeTokenizer>>): Promise<void> {
  expect(tokenizer.fileInfo.size).toBe(fileSize);
  for (const position of [0, 50_000, fileSize - 16]) {
    const buffer = new Uint8Array(16);
    await tokenizer.readBuffer(buffer, { position });
    expect(buffer).toEqual(fileData.slice(position, position + 16));
  }
}

describe('makeTokenizer in a browser, with a server of another origin', () => {
  beforeEach(async () => {
    await Promise.all([receivedBy(exposed), receivedBy(hidden)]);
  });

  it.each([
    ['with a HEAD request', undefined, ['HEAD', 'GET', 'GET', 'GET']],
    ['without a HEAD request', avoidHead, ['GET', 'GET', 'GET']]
  ])('should read a file when `Content-Range` is exposed, %s', async (_, config, methods) => {
    const tokenizer = await makeTokenizer(`${exposed}/file`, config);

    await expectContent(tokenizer);
    expect(tokenizer.fileInfo.mimeType).toBe('audio/mpeg');
    // No preflight requests: a single range is allowed without
    expect((await receivedBy(exposed)).map(({ method }) => method)).toEqual(methods);
  });

  it('should take the size from HEAD, when `Content-Range` is not exposed', async () => {
    await expectContent(await makeTokenizer(`${hidden}/file`));
    expect((await receivedBy(hidden)).map(({ method }) => method)).toEqual(['HEAD', 'GET', 'GET', 'GET']);
  });

  it('should not take the size of a compressed file from HEAD', async () => {
    // The browser hides `Content-Encoding`, so it has to ask for the file as is
    await expectContent(await makeTokenizer(`${hidden}/compressible`));
  });

  it('should read a file, when HEAD is compressed anyway', async () => {
    // Chrome rejects such a response, as the request did not allow compression
    await expect(
      fetch(`${hidden}/compressed-head`, { method: 'HEAD', headers: { Range: 'bytes=0-' } })
    ).rejects.toThrow(TypeError);
    await expect(makeTokenizer(`${hidden}/compressed-head`)).rejects.toThrow('Failed to resolve content range');
    await expectContent(await makeTokenizer(`${hidden}/compressed-head`, undefined, { fileSize }));
  });

  it('should confirm the size, when HEAD is answered with a range', async () => {
    await expectContent(await makeTokenizer(`${hidden}/partial-head`));
    expect((await receivedBy(hidden)).map(({ method }) => method)).toEqual(['HEAD', 'HEAD', 'GET', 'GET', 'GET']);
  });

  it('should not take the length of a part of the file from HEAD', async () => {
    await expect(makeTokenizer(`${hidden}/capped-head`)).rejects.toThrow('Failed to resolve content range');
    await expectContent(await makeTokenizer(`${hidden}/capped-head`, undefined, { fileSize }));
  });

  it('should reject when `Content-Range` is not exposed, without a HEAD request', async () => {
    await expect(makeTokenizer(`${hidden}/file`, avoidHead)).rejects.toThrow('Failed to resolve content range');
  });

  it('should prefer the file size provided, when `Content-Range` is not exposed', async () => {
    await expect(makeTokenizer(`${hidden}/file`, undefined, { fileSize: 10 })).rejects.toThrow(
      'does not fit the file size of 10 bytes'
    );
  });

  it('should read a file when `Content-Range` is not exposed, with the file size provided', async () => {
    await expectContent(await makeTokenizer(`${hidden}/file`, avoidHead, { fileSize }));
  });

  it('should request the resolved URL directly, after a redirect to another origin', async () => {
    const tokenizer = await makeTokenizer(`${exposed}/redirect-to-other`, avoidHead, { fileSize, resolveUrl: true });

    await expectContent(tokenizer);
    expect(await receivedBy(exposed)).toHaveLength(1);
    expect((await receivedBy(hidden)).map(({ path }) => path)).toEqual(['/file', '/file', '/file']);
  });

  it('should send credentials added by a custom `fetch`', async () => {
    const authorize: HttpFetch = (url, init) =>
      fetch(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer secret' } });
    const tokenizer = await makeTokenizer(`${exposed}/protected`, avoidHead, { fetch: authorize });

    await expectContent(tokenizer);
    const requests = await receivedBy(exposed);
    expect(requests[0].method).toBe('OPTIONS');
    expect(requests.filter(({ method }) => method === 'GET')).toHaveLength(3);
  });

  it('should call a `fetch` passed on as is', async () => {
    await expectContent(await makeTokenizer(`${exposed}/file`, avoidHead, { fetch }));
  });
});
