import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  path: string;
  range?: string;
  authorization?: string;
}

/**
 * Minimal HTTP server for offline tests, serving one in-memory file.
 *
 * - `/file`: supports HEAD, GET and range requests
 * - `/redirect`: redirects to `/file`
 * - `/protected`: as `/file`, but answers 401 without the header `Authorization: Bearer secret`
 * - `/no-accept-ranges`: as `/file`, but without the header `Accept-Ranges`
 * - `/accept-ranges-none`: as `/file`, but answers HEAD with `Accept-Ranges: none`
 * - `/accept-ranges-bytes-twice`: as `/file`, but sends the header `Accept-Ranges: bytes` twice
 * - `/accept-ranges-none-twice`: as `/file`, but answers HEAD with the header `Accept-Ranges: none` twice
 * - `/compressible`: as `/file`, but answers HEAD with the size of a compressed file if the client accepts that
 * - `/capped-head`: as `/partial-head`, but answers HEAD with a range of the first 1000 bytes only
 * - `/compressed-none`: answers HEAD with the size of a compressed file and `Accept-Ranges: none`
 * - `/compressed-head`: answers HEAD with the size of a compressed file, and ranges as `/no-content-range`
 * - `/head-without-size/<value>`: as `/file`, but answers HEAD with `Accept-Ranges: <value>` and without `Content-Length`
 * - `/no-content-range`: answers HEAD as `/file`, other methods as `/file`, but without the header `Content-Range`, as seen by a browser if it is not exposed
 * - `/no-content-range-chunked`: as `/no-content-range`, but also without `Content-Length`
 * - `/partial-head`: as `/file`, but answers HEAD with a range as well (206), without the header `Accept-Ranges`
 * - `/redirect-no-content-range`: redirects to `/no-content-range`
 * - `/unknown-size`: as `/file`, but with an unknown file size in `Content-Range`
 * - `/no-range`: ignores the `Range` header and does not announce range support
 * - `/head-status/<status>`: answers HEAD with the given error status, other methods as `/file`
 * - `/ignored-range`: announces range support, but ignores the `Range` header
 * - `/redirect-to-other`: redirects to `redirectTarget`, a URL of another server for example
 * - `/requests`: returns the requests recorded since the last time, for a test running in a browser
 * - any other path: 404
 */
export class RangeServer {
  public readonly requests: RecordedRequest[] = [];
  public origin = '';
  public redirectTarget = '/file';

  private readonly server: Server = createServer((request, response) => {
    this.handle(request, response);
  });

  constructor(
    private readonly data: Uint8Array,
    private readonly contentType = 'application/octet-stream',
    /** Headers added to each response, to allow requests from another origin for example */
    private readonly extraHeaders: Record<string, string> = {}
  ) {}

  public async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = this.server.address() as AddressInfo;
    this.origin = `http://127.0.0.1:${address.port}`;
  }

  public async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      this.server.close(error => (error ? reject(error) : resolve()));
    });
  }

  public url(path: string): string {
    return this.origin + path;
  }

  /**
   * @return Recorded requests with the given HTTP method
   */
  public requestsWith(method: string): RecordedRequest[] {
    return this.requests.filter(request => request.method === method);
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    const method = request.method ?? 'GET';
    const path = request.url ?? '/';
    const range = request.headers.range;
    const authorization = request.headers.authorization;
    for (const [name, value] of Object.entries(this.extraHeaders)) {
      response.setHeader(name, value);
    }
    if (path === '/requests') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(this.requests.splice(0)));
      return;
    }
    this.requests.push({ method, path, range, authorization });

    if (method === 'OPTIONS') {
      response.writeHead(204).end();
      return;
    }

    switch (path) {
      case '/redirect-to-other':
        response.writeHead(302, { Location: this.redirectTarget }).end();
        return;
      case '/redirect':
        response.writeHead(302, { Location: '/file' }).end();
        return;
      case '/file':
        this.sendFile(method, range, response);
        return;
      case '/protected':
        if (authorization === 'Bearer secret') {
          this.sendFile(method, range, response);
        } else {
          this.send(response, method, 401, {}, new Uint8Array(0));
        }
        return;
      case '/no-accept-ranges':
        this.sendFile(method, range, response, {});
        return;
      case '/accept-ranges-none':
        this.sendFile(method, range, response, { 'Accept-Ranges': 'none' });
        return;
      case '/accept-ranges-bytes-twice':
        this.sendFile(method, range, response, { 'Accept-Ranges': ['bytes', 'bytes'] });
        return;
      case '/accept-ranges-none-twice':
        this.sendFile(method, range, response, { 'Accept-Ranges': ['none', 'none'] });
        return;
      case '/redirect-no-content-range':
        response.writeHead(302, { Location: '/no-content-range' }).end();
        return;
      case '/compressible':
        if (method === 'HEAD' && /gzip/.test(request.headers['accept-encoding'] ?? '')) {
          this.sendCompressedHead(response);
          return;
        }
        this.sendFile(method, range, response);
        return;
      case '/compressed-none':
        this.sendCompressedHead(response, 'none');
        return;
      case '/capped-head':
      case '/partial-head':
        if (method === 'HEAD' && range === 'bytes=0-') {
          const last = path === '/capped-head' ? 999 : this.data.length - 1;
          this.sendFile(method, `bytes=0-${last}`, response, {});
          return;
        }
        this.sendFile(method, range, response, {});
        return;
      case '/compressed-head':
        if (method === 'HEAD') {
          this.sendCompressedHead(response);
          return;
        }
        this.sendPartial(path, range, response);
        return;
      case '/no-content-range':
      case '/no-content-range-chunked':
      case '/unknown-size':
        if (method === 'HEAD') {
          this.sendFile(method, range, response);
          return;
        }
        this.sendPartial(path, range, response);
        return;
      case '/no-range':
        this.send(response, method, 200, {}, this.data);
        return;
      case '/ignored-range':
        this.send(response, method, 200, { 'Accept-Ranges': 'bytes' }, this.data);
        return;
      default: {
        const headWithoutSize = /^\/head-without-size\/(.+)$/.exec(path);
        if (headWithoutSize) {
          if (method === 'HEAD') {
            response.writeHead(200, { 'Accept-Ranges': decodeURIComponent(headWithoutSize[1]) }).end();
          } else {
            this.sendFile(method, range, response);
          }
          return;
        }
        const headStatus = /^\/head-status\/(\d{3})$/.exec(path);
        if (headStatus) {
          if (method === 'HEAD') {
            this.send(
              response,
              method,
              Number(headStatus[1]),
              { 'Accept-Ranges': 'bytes' },
              new TextEncoder().encode('Not supported')
            );
          } else {
            this.sendFile(method, range, response);
          }
          return;
        }
        this.send(response, method, 404, {}, new TextEncoder().encode('Not found'));
      }
    }
  }

  private sendFile(
    method: string,
    range: string | undefined,
    response: ServerResponse,
    acceptRanges: Record<string, string | string[]> = { 'Accept-Ranges': 'bytes' }
  ): void {
    const match = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : null;
    if (!match) {
      this.send(response, method, 200, acceptRanges, this.data);
      return;
    }
    const first = Number.parseInt(match[1], 10);
    const last = Math.min(Number.parseInt(match[2], 10), this.data.length - 1);
    if (first > last) {
      this.send(response, method, 416, { 'Content-Range': `bytes */${this.data.length}` }, new Uint8Array(0));
      return;
    }
    this.send(
      response,
      method,
      206,
      { ...acceptRanges, 'Content-Range': `bytes ${first}-${last}/${this.data.length}` },
      this.data.subarray(first, last + 1)
    );
  }

  private sendCompressedHead(response: ServerResponse, acceptRanges = 'bytes'): void {
    response
      .writeHead(200, { 'Accept-Ranges': acceptRanges, 'Content-Encoding': 'gzip', 'Content-Length': 5000 })
      .end();
  }

  private sendPartial(path: string, range: string | undefined, response: ServerResponse): void {
    const [first, last] = (range ?? 'bytes=0-0').replace('bytes=', '').split('-').map(Number);
    const body = this.data.subarray(first, last + 1);
    response.writeHead(206, {
      ...(path === '/no-content-range-chunked' ? {} : { 'Content-Length': body.length }),
      ...(path === '/unknown-size' ? { 'Content-Range': `bytes ${first}-${first + body.length - 1}/*` } : {})
    });
    response.end(body);
  }

  private send(
    response: ServerResponse,
    method: string,
    status: number,
    headers: Record<string, string | string[]>,
    body: Uint8Array
  ): void {
    response.writeHead(status, { 'Content-Type': this.contentType, 'Content-Length': body.length, ...headers });
    response.end(method === 'HEAD' ? undefined : body);
  }
}
