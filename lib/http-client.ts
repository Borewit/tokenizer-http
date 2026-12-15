import type { IHeadRequestInfo, IRangeRequestClient, IRangeRequestResponse } from '@tokenizer/range';
import { createDebug } from 'obug';
import { ResponseInfo } from './response-info.js'; // Add 'fetch' API for node.js

const debug = createDebug('streaming-http-token-reader:http-client');

/**
 * Configuration options for the HTTP client.
 */
export type HttpClientConfig = {
  resolveUrl?: boolean;
};

const DEFAULT_CONFIG: HttpClientConfig = {
  resolveUrl: false
};

/**
 * Simple HTTP-client, which works both in node.js and browser
 */
export class HttpClient implements IRangeRequestClient {
  public resolvedUrl?: string;
  private readonly config: HttpClientConfig;
  private readonly abortController = new AbortController();

  constructor(
    private url: string,
    config?: HttpClientConfig
  ) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  public async getHeadInfo(): Promise<IHeadRequestInfo> {
    const response = new ResponseInfo(await fetch(this.url, { method: 'HEAD', signal: this.abortController.signal }));
    const { ok, status } = response.response;
    if (this.config.resolveUrl && (ok || status === 405 || status === 501)) {
      this.resolvedUrl = response.response.url;
    }
    if (!ok) {
      if (status === 405 || status === 501) {
        // HEAD is not supported: without a size, the file information is taken from a range request
        return { size: 0, acceptPartialRequests: false };
      }
      throw new Error(`Unexpected HTTP response status=${status}`);
    }
    return response.toRangeRequestResponse();
  }

  public async getResponse(method: string, range?: [number, number]): Promise<IRangeRequestResponse> {
    const headers = new Headers();
    if (range) {
      debug(`_getResponse ${method} ${range[0]}..${range[1]}`);
      headers.set('Range', `bytes=${range[0]}-${range[1]}`);
    } else {
      debug(`_getResponse ${method} (range not provided)`);
    }

    const response = new ResponseInfo(
      await fetch(this.resolvedUrl || this.url, { method, headers, signal: this.abortController.signal })
    );
    if (response.response.ok) {
      if (this.config.resolveUrl) {
        this.resolvedUrl = response.response.url;
      }
      return response.toRangeRequestResponse(range !== undefined);
    }
    throw new Error(`Unexpected HTTP response status=${response.response.status}`);
  }

  public abort(): void {
    debug('abort');
    this.abortController.abort();
  }
}
