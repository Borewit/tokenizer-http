import * as rangeTokenizer from '@tokenizer/range';
import type { IRandomAccessTokenizer } from 'strtok3';
import { HttpClient, type HttpClientConfig } from './http-client.js';

export { HttpClient, HttpClientConfig, HttpFetch, HttpRequestInit } from './http-client.js';

/**
 * Create and initialize the HTTP tokenizer
 * @param url URL to resource to stream with tokenizer
 * @param tokenizerConfig Tokenizer configuration options
 * @param httpClientConfig HTTP client configuration options
 * @return Tokenizer, supporting random access
 */
export async function makeTokenizer(
  url: string,
  tokenizerConfig?: rangeTokenizer.IRangeRequestConfig,
  httpClientConfig?: HttpClientConfig
): Promise<IRandomAccessTokenizer> {
  const httpClient = new HttpClient(url, httpClientConfig);
  return rangeTokenizer.tokenizer(httpClient, tokenizerConfig);
}
