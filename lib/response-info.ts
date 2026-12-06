import {
  type IContentRangeType,
  type IRangeRequestResponse,
  parseContentRange as rangeParseContentRange
} from '@tokenizer/range';

export class ResponseInfo {
  constructor(public response: Response) {}

  private getContentLength(): number | undefined {
    const contentLength = this.response.headers.get('Content-Length');
    return contentLength ? Number.parseInt(contentLength, 10) : undefined;
  }

  public getAcceptRangesHeaderValue(): string | null {
    return this.response.headers.get('Accept-Ranges');
  }

  public getContentType(): string | null {
    return this.response.headers.get('Content-Type');
  }

  public acceptRanges() {
    const value = this.getAcceptRangesHeaderValue();
    return value !== null && value.trim().toLowerCase() === 'bytes';
  }

  private getContentRange(): IContentRangeType | undefined {
    const contentRange = this.response.headers.get('Content-Range');
    if (!contentRange) {
      return;
    }
    return rangeParseContentRange(contentRange);
  }

  /**
   * @param rangeRequested - Set if a range was requested, the body is then only read from a partial (206) response
   */
  public toRangeRequestResponse(rangeRequested = false): IRangeRequestResponse {
    const contentRange = this.getContentRange();
    const size = contentRange ? contentRange.instanceLength : this.getContentLength();
    if (typeof size !== 'number') {
      throw new Error('Could not determine file-size from HTTP response');
    }
    // Release the response without downloading its body
    const discardBody = async () => this.response.body?.cancel();
    return {
      url: this.response.url,
      size,
      mimeType: this.getContentType() ?? undefined,
      acceptPartialRequests: this.acceptRanges(),
      contentRange,
      arrayBuffer: async () => {
        if (rangeRequested && this.response.status !== 206) {
          // The server ignored the `Range` header: the body is the entire file, not the requested range
          await discardBody();
          throw new Error(`Server did not respond with the requested range, HTTP status=${this.response.status}`);
        }
        return new Uint8Array(await this.response.arrayBuffer());
      },
      discardBody
    };
  }
}
