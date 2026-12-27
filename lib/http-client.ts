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
   * `Content-Range` of another origin. A size provided by the server takes precedence.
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
  /** File size provided by the server in response to HEAD */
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
    const response = new ResponseInfo(await this.request('HEAD', this.url));
    const { ok, status } = response.response;
    if (ok || status === 405 || status === 501) {
      this.updateResolvedUrl(response.response);
    }
    if (!ok) {
      if (status === 405 || status === 501) {
        // HEAD is not supported: without a size, the file information is taken from a range request
        return { size: 0, acceptPartialRequests: false };
      }
      throw new Error(`Unexpected HTTP response status=${status}`);
    }
    this.headSize = response.getSize() || undefined;
    if (response.isRangeSupportUnknown() || (response.acceptRanges() && response.getSize() === undefined)) {
      // Without a size, the range support and the size are taken from a range request
      return {
        url: response.response.url,
        size: 0,
        mimeType: response.getContentType() ?? undefined,
        acceptPartialRequests: false
      };
    }
    return response.toRangeRequestResponse();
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
      fileSize: this.getKnownFileSize()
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

  /**
   * @return File size to complete a response with, only if the caller provided one; the size of the server takes precedence
   */
  private getKnownFileSize(): number | undefined {
    const { fileSize } = this.config;
    return fileSize === undefined ? undefined : (this.headSize ?? fileSize);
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
