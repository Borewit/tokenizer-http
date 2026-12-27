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
  /** File size, from the response to HEAD or provided by the caller */
  fileSize?: number;
};

function assertWithinFile(lastBytePosition: number, fileSize: number): void {
  if (lastBytePosition >= fileSize) {
    throw new Error(`Partial response up to byte ${lastBytePosition} does not fit the file size of ${fileSize} bytes`);
  }
}

/**
 * @return Last byte position of a partial response without `Content-Range`
 * @throws Error if the response is longer than the range requested, or does not fit the file
 */
function getLastBytePosition(length: number, [first, last]: [number, number], fileSize: number): number {
  const lastBytePosition = first + length - 1;
  if (lastBytePosition > last) {
    throw new Error(`Partial response of ${length} bytes exceeds the range requested`);
  }
  assertWithinFile(lastBytePosition, fileSize);
  return lastBytePosition;
}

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

  /**
   * @return `false` if the header is missing, or hidden by a browser
   */
  public hasContentRange(): boolean {
    return this.response.headers.has('Content-Range');
  }

  private getContentRange(): IContentRangeType | undefined {
    const contentRange = this.response.headers.get('Content-Range');
    if (!contentRange) {
      return this.deriveContentRange();
    }
    const parsed = rangeParseContentRange(contentRange);
    const { fileSize } = this.requested;
    if (parsed.instanceLength !== undefined || fileSize === undefined) {
      return parsed;
    }
    assertWithinFile(parsed.lastBytePosition as number, fileSize);
    return { ...parsed, instanceLength: fileSize };
  }

  /**
   * Derive the `Content-Range` of a partial response from the request and the file size known before.
   * In a browser, a server of another origin has to expose that header, while `Content-Length` can always be read.
   */
  private deriveContentRange(): IContentRangeType | undefined {
    const { range, fileSize } = this.requested;
    if (this.response.status !== 206 || !range || fileSize === undefined) {
      return;
    }
    const firstBytePosition = range[0];
    const length = this.getContentLength();
    if (length === undefined) {
      // The last byte is unknown until the body is read
      return { firstBytePosition, instanceLength: fileSize };
    }
    return {
      firstBytePosition,
      lastBytePosition: getLastBytePosition(length, range, fileSize),
      instanceLength: fileSize
    };
  }

  /**
   * @return `true` if the body is compressed; a browser hides this header if the server of another origin does not expose it
   */
  public isCompressed(): boolean {
    const encoding = this.response.headers.get('Content-Encoding')?.trim().toLowerCase();
    return !!encoding && encoding !== 'identity';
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
        const data = new Uint8Array(await this.response.arrayBuffer());
        const { range } = this.requested;
        if (range && contentRange && contentRange.lastBytePosition === undefined) {
          // The length was unknown until now: check it, as the offset of a longer body is not certain
          getLastBytePosition(data.byteLength, range, size);
        }
        return data;
      },
      discardBody
    };
  }
}
