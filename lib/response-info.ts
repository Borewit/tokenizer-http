import {
  type IContentRangeType,
  type IRangeRequestResponse,
  parseContentRange as rangeParseContentRange
} from '@tokenizer/range';

/**
 * What is known about the requested file, to complete a response of which not all headers can be read
 */
export type RequestInfo = {
  /** First and last byte requested */
  range?: [number, number];
  /** File size provided by the caller */
  fileSize?: number;
};

export class ResponseInfo {
  constructor(
    public response: Response,
    private readonly requested: RequestInfo = {}
  ) {}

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
      return this.deriveContentRange();
    }
    const parsed = rangeParseContentRange(contentRange);
    return { ...parsed, instanceLength: parsed.instanceLength ?? this.requested.fileSize };
  }

  /**
   * Derive the `Content-Range` of a partial response from the request and the file size provided by the caller.
   * In a browser, a server of another origin has to expose that header, while `Content-Length` can always be read.
   */
  private deriveContentRange(): IContentRangeType | undefined {
    const { range, fileSize } = this.requested;
    if (this.response.status !== 206 || !range || fileSize === undefined) {
      return;
    }
    const [first, last] = range;
    const expected = Math.min(last, fileSize - 1) - first + 1;
    const length = this.getContentLength() ?? expected;
    if (length > expected) {
      throw new Error(`Partial response of ${length} bytes, expected ${expected}: check the \`fileSize\` provided`);
    }
    return { firstBytePosition: first, lastBytePosition: first + length - 1, instanceLength: fileSize };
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
