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

  /**
   * @return Entries of the header `Accept-Ranges`, which is a list; `fetch` also combines a repeated header to a list
   */
  private getAcceptedRanges(): string[] {
    const entries = this.getAcceptRangesHeaderValue()?.split(',') ?? [];
    return entries.map(entry => entry.trim().toLowerCase()).filter(entry => entry !== '');
  }

  public acceptRanges() {
    return this.getAcceptedRanges().includes('bytes');
  }

  /**
   * @return `true` if the header `Accept-Ranges` is missing or unclear; it is optional, also with range support
   */
  public isRangeSupportUnknown(): boolean {
    const ranges = this.getAcceptedRanges();
    return !ranges.includes('bytes') && (ranges.length === 0 || ranges.some(range => range !== 'none'));
  }

  private getContentRange(): IContentRangeType | undefined {
    const contentRange = this.response.headers.get('Content-Range');
    if (!contentRange) {
      return;
    }
    return rangeParseContentRange(contentRange);
  }

  /**
   * @return File size, or `undefined` if the server did not send it
   */
  public getSize(): number | undefined {
    const contentRange = this.getContentRange();
    return contentRange ? contentRange.instanceLength : this.getContentLength();
  }

  /**
   * @param rangeRequested - Set if a range was requested, the body is then only read from a partial (206) response
   * @return Response which always has the file size
   */
  public toRangeRequestResponse(rangeRequested = false): IRangeRequestResponse & { size: number } {
    const contentRange = this.getContentRange();
    const size = this.getSize();
    if (typeof size !== 'number') {
      throw new Error('Could not determine file-size from HTTP response');
    }
    // A partial response proves range support, whatever the header `Accept-Ranges` says
    const isPartial = this.response.status === 206 && contentRange?.firstBytePosition !== undefined;
    // Release the response without downloading its body
    const discardBody = async () => this.response.body?.cancel();
    return {
      url: this.response.url,
      size,
      mimeType: this.getContentType() ?? undefined,
      acceptPartialRequests: isPartial || this.acceptRanges(),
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
