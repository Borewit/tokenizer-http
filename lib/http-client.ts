import type { IHeadRequestInfo, IRangeRequestClient, IRangeRequestResponse } from '@tokenizer/range';
import { createDebug } from 'obug';
import { ResponseInfo } from './response-info.js'; // Add 'fetch' API for node.js

const debug = createDebug('streaming-http-token-reader:http-client');

/**
 * Request options passed to a custom `fetch` function
 */
export type HttpRequestInit = {
  method: string;
  /** Plain object, includes the `Range` header if a range is requested */
  headers: Record<string, string>;
  signal: AbortSignal;
};

/**
 * Function sending a request, the global `fetch` for example
 */
export type HttpFetch = (url: string, init: HttpRequestInit) => Promise<Response>;

/**
 * Configuration options for the HTTP client.
 */
export type HttpClientConfig = {
  resolveUrl?: boolean;
  /**
   * Sends the requests instead of the global `fetch`, to add headers for example
   */
  fetch?: HttpFetch;
  /**
   * File size in bytes, if known. Used when the server does not provide it, or when a browser hides the header
   * `Content-Range` of another origin. The size in `Content-Range` takes precedence, the size provided by HEAD does not.
   */
  fileSize?: number;
};

const DEFAULT_CONFIG: HttpClientConfig = {
  resolveUrl: false
};

/**
 * Simple HTTP-client, which works both in node.js and browser
 */
export class HttpClient implements IRangeRequestClient {
  public resolvedUrl?: string;
  /** File size provided by the server in response to HEAD, `undefined` if it differs from the size configured */
  private headSize?: number;
  private readonly config: HttpClientConfig;
  private readonly abortController = new AbortController();

  constructor(
    private url: string,
    config?: HttpClientConfig
  ) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    const { fileSize } = this.config;
    if (fileSize !== undefined && (!Number.isSafeInteger(fileSize) || fileSize < 0)) {
      throw new RangeError('fileSize must be a non-negative safe integer');
    }
  }

  public async getHeadInfo(): Promise<IHeadRequestInfo> {
    // With a range, `fetch` asks for the file without compression, so `Content-Length` is the size of the file.
    // Servers ignore the range (200), or answer with the range of the entire file (206).
    let response: ResponseInfo;
    try {
      response = new ResponseInfo(await this.request('HEAD', this.url, { Range: 'bytes=0-' }));
    } catch (error) {
      if (!(error instanceof TypeError)) {
        throw error;
      }
      // A network error, also if a browser rejects a response which is compressed nonetheless: try a range request
      debug('HEAD request failed', error);
      return { size: 0, acceptPartialRequests: false };
    }
    const { ok, status } = response.response;
    const isRefused = status === 405 || status === 416 || status === 501;
    if (ok || isRefused) {
      this.updateResolvedUrl(response.response);
    }
    if (!ok) {
      if (isRefused) {
        // HEAD is not supported, or not with a range: without a size, the file information is taken from a range request
        return { size: 0, acceptPartialRequests: false };
      }
      throw new Error(`Unexpected HTTP response status=${status}`);
    }
    const info = { url: response.response.url, mimeType: response.getContentType() ?? undefined };
    // The size of a compressed response is not the size of the file, of which ranges are requested
    let size = response.isCompressed() ? undefined : response.getSize();
    if (size !== undefined && !response.hasContentRange() && !(await this.isFileSize(size, status))) {
      size = undefined;
    }
    this.headSize = size || undefined;
    if (status === 206 && size !== undefined) {
      // Proves range support, also if a browser hides the headers
      return { ...info, size, acceptPartialRequests: true };
    }
    if (status === 206 || response.isRangeSupportUnknown() || (response.acceptRanges() && size === undefined)) {
      // Without a size, the range support and the size are taken from a range request
      return { ...info, size: 0, acceptPartialRequests: false };
    }
    if (size === undefined) {
      const { fileSize } = this.config;
      if (fileSize === undefined) {
        throw new Error('Could not determine file-size from HTTP response');
      }
      return { ...info, size: fileSize, acceptPartialRequests: false };
    }
    return response.toRangeRequestResponse();
  }

  /**
   * Check if the length of a response to HEAD, without a readable `Content-Range`, is the size of the file.
   * It can be the length of a part of the file (206), or of the compressed file if a browser hides `Content-Encoding`.
   */
  private async isFileSize(length: number, status: number): Promise<boolean> {
    if (this.config.fileSize !== undefined) {
      return length === this.config.fileSize;
    }
    if (status !== 206) {
      return true;
    }
    try {
      const response = new ResponseInfo(await this.request('HEAD', this.resolvedUrl || this.url));
      return response.response.status === 200 && !response.isCompressed() && response.getSize() === length;
    } catch (error) {
      if (this.abortController.signal.aborted) {
        throw error;
      }
      debug('Failed to confirm the file size', error);
      return false;
    }
  }

  public async getResponse(method: string, range?: [number, number]): Promise<IRangeRequestResponse> {
    const headers: Record<string, string> = {};
    if (range) {
      debug(`_getResponse ${method} ${range[0]}..${range[1]}`);
      headers.Range = `bytes=${range[0]}-${range[1]}`;
    } else {
      debug(`_getResponse ${method} (range not provided)`);
    }

    const response = new ResponseInfo(await this.request(method, this.resolvedUrl || this.url, headers), {
      range,
      fileSize: this.headSize ?? this.config.fileSize
    });
    try {
      if (!response.response.ok) {
        throw new Error(`Unexpected HTTP response status=${response.response.status}`);
      }
      this.updateResolvedUrl(response.response);
      return response.toRangeRequestResponse(range !== undefined);
    } catch (error) {
      // The body is not going to be read: release it, without hiding the error if that fails
      response.response.body?.cancel().catch(() => undefined);
      throw error;
    }
  }

  public abort(): void {
    debug('abort');
    this.abortController.abort();
  }

  private updateResolvedUrl({ url }: Response): void {
    // A response constructed by a custom `fetch` has an empty URL
    if (this.config.resolveUrl && url) {
      this.resolvedUrl = url;
    }
  }

  private request(method: string, url: string, headers: Record<string, string> = {}): Promise<Response> {
    // Called without `this`, as browsers reject a `fetch` called as method of another object
    const send = this.config.fetch ?? fetch;
    return send(url, { method, headers, signal: this.abortController.signal });
  }
}
