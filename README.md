[![Node.js CI](https://github.com/Borewit/tokenizer-http/actions/workflows/nodejs-ci.yml/badge.svg?branch=master)](https://github.com/Borewit/tokenizer-http/actions/workflows/nodejs-ci.yml)
[![codecov](https://codecov.io/gh/Borewit/tokenizer-http/branch/master/graph/badge.svg)](https://codecov.io/gh/Borewit/tokenizer-http)
[![CodeQL](https://github.com/Borewit/tokenizer-http/actions/workflows/github-code-scanning/codeql/badge.svg?branch=master)](https://github.com/Borewit/tokenizer-http/actions/workflows/github-code-scanning/codeql)
[![npm version](https://badge.fury.io/js/%40tokenizer%2Fhttp.svg)](https://www.npmjs.com/package/@tokenizer/http)
[![npm downloads](https://img.shields.io/npm/dm/@tokenizer/http.svg)](https://npmcharts.com/compare/@tokenizer/http?interval=30)
[![Known Vulnerabilities](https://snyk.io/test/github/Borewit/tokenizer-http/badge.svg?targetFile=package.json)](https://snyk.io/test/github/Borewit/tokenizer-http?targetFile=package.json)

# @tokenizer/http

Specialized [strtok3 tokenizer](https://github.com/Borewit/strtok3#tokenizer) for HTTP(S) [RFC-7233](https://tools.ietf.org/html/rfc7233#section-2.3) [range request](https://developer.mozilla.org/en-US/docs/Web/HTTP/Range_requests) transfer.

The [range request](https://developer.mozilla.org/en-US/docs/Web/HTTP/Range_requests) will ensure only the data is downloaded, which is actually being read, and data [ignored](https://github.com/Borewit/strtok3#method-tokenizerignore) will not be downloaded.

The range request mechanism is derived from [@tokenizer/range](https://github.com/Borewit/tokenizer-range).

## Installation

Install using [npm](https://www.npmjs.com/get-npm):
```shell script
npm install @tokenizer/http
```

or using [yarn](https://yarnpkg.com/):
```shell script
yarn add @tokenizer/http
```

## Usage

### Configuration options

`makeTokenizer(url, tokenizerConfig, httpClientConfig)`

Returns a random-access tokenizer: the read position can be changed with `setPosition()`.

Earlier versions declared the result as an `ITokenizer`.
A function replacing `makeTokenizer`, in a test for example, has to be declared as returning `Promise<IRandomAccessTokenizer>` as well.

Tokenizer options, see [@tokenizer/range](https://github.com/Borewit/tokenizer-range#usage):

* `abortSignal`, `AbortSignal`. Cancels the HTTP requests of the tokenizer. Use `AbortSignal.timeout(ms)` for a timeout.
* `avoidHeadRequests`, `boolean`, default value is `false`. Determine the file size with a range request instead of a HEAD request.
* `initialChunkSize`, `number`, default value is `4096`. Size of the range request used to determine the file size.
* `minimumChunkSize`, `number`, default value is `1024`. Minimum number of bytes downloaded per request.

HTTP client options:

* `resolveUrl`, `boolean`, default value is `false`. Send the requests following the first one directly to the URL the first request was redirected to.
* `fileSize`, `number`. File size in bytes, if you know it, from a file listing for example. Used when the server does not provide the size, see [Server requirements](#server-requirements). The size in the header `Content-Range` takes precedence, the size provided by a HEAD request does not.
* `fetch`, `(url, init) => Promise<Response>`, default is the global `fetch`. Sends the requests, to add headers or to use a proxy for example. Pass on `init`, which has the `method`, the `headers` as a plain object, and the `signal`.

### Example

```js
import { parseFromTokenizer } from 'music-metadata';
import { makeTokenizer } from '@tokenizer/http';

const audioTrackUrl = 'https://test-audio.netlify.app/Various%20Artists%20-%202009%20-%20netBloc%20Vol%2024_%20tiuqottigeloot%20%5BMP3-V2%5D/01%20-%20Diablo%20Swing%20Orchestra%20-%20Heroines.mp3';

const httpTokenizer = await makeTokenizer(audioTrackUrl, { abortSignal: AbortSignal.timeout(10_000) });
const metadata = await parseFromTokenizer(httpTokenizer);
console.log('metadata:', metadata);
```

### Authentication and WebDAV

Use the `fetch` option to send credentials with each request.
This also reads files from a WebDAV server, such as Nextcloud:

```js
import { makeTokenizer } from '@tokenizer/http';

const fileUrl = 'https://dav.example.com/music/track.flac';
const authorization = `Basic ${btoa(`${username}:${password}`)}`;

const tokenizer = await makeTokenizer(fileUrl, undefined, {
  fetch: (url, init) => {
    // Only send the credentials to the server they are meant for
    if (new URL(url).origin !== new URL(fileUrl).origin) {
      return fetch(url, init);
    }
    return fetch(url, { ...init, headers: { ...init.headers, Authorization: authorization } });
  }
});
```

`btoa` encodes characters as Latin-1, while most servers expect UTF-8.
If the user name or password has characters outside ASCII, such as `é`, encode them as UTF-8 first:

```js
const credentials = new TextEncoder().encode(`${username}:${password}`);
const authorization = `Basic ${btoa(String.fromCharCode(...credentials))}`;
```

If the server redirects to another origin, `fetch` does not send the `Authorization` header there.
With `resolveUrl` enabled, the next requests go directly to the other origin, and `url` is that address.
The example therefore compares the origin of `url` before adding the credentials, to not send them to another server.

In a browser, the server also has to allow the `Authorization` header with `Access-Control-Allow-Headers`.

## Server requirements

The server needs to send the following headers:

| HTTP header-| Value |
|-------------|-------|
| [Access-Control-Allow-Origin](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Access-Control-Allow-Origin)     | "*"                             |
| [Access-Control-Allow-Methods](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Access-Control-Allow-Methods)   | "GET,HEAD,OPTIONS"              |
| [Access-Control-Allow-Headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Access-Control-Allow-Headers)   | "Content-Type, Range"           |
| [Access-Control-Expose-Headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Access-Control-Expose-Headers) | "Content-Length, Content-Range" |

The server also needs to support range requests.
The header `Accept-Ranges: bytes` is optional: without it, an additional range request is sent to find out.
To avoid that request in a browser, add `Accept-Ranges` to `Access-Control-Expose-Headers`.

#### If the server does not expose `Content-Range`

In a browser, the header `Content-Range` of another origin can only be read if the server exposes it.
Many S3 buckets do not.
The file size is then taken from the response to the HEAD request, which has the header `Range: bytes=0-` to get the size without compression.
If the server refuses HEAD requests, pass the file size as `fileSize`, if you know it:

```js
const tokenizer = await makeTokenizer(url, { avoidHeadRequests: true }, { fileSize: 4_815_162 });
```

Some servers compress the response to HEAD, although the request does not allow that.
Chrome rejects such a response, but Firefox does not, and hides the header `Content-Encoding` if it is not exposed.
The size of the compressed file is then taken as the file size, unless you pass `fileSize`.

The server still has to answer range requests with status 206, and with the range requested: a browser cannot verify that without `Content-Range`.
`avoidHeadRequests` is required for a presigned S3 link, which only allows the `GET` method.

#### Apache

Example configuring Apache for streaming. Add the following to `.htaccess` in the folder sharing your audio tracks:
```
Header set Access-Control-Allow-Origin "*"
Header set Access-Control-Allow-Methods "GET,HEAD,OPTIONS"
Header set Access-Control-Allow-Headers "Content-Type, User-Agent, If-Modified-Since, Cache-Control, Range"
Header set Access-Control-Expose-Headers "Content-Length, Content-Range"
```

Try if range request is supported:
```bash
curl -v -L --header "range: bytes=1-8" http://localhost:8080/bbb/test
```

## Dependencies

```mermaid
graph TD;
    H("@tokenizer/http")-->R("@tokenizer/range")
    H-->S(strtok3)
    H-->O(obug)
    S3("@tokenizer/s3")-->R
    S3-->S
    R-->S
    R-->O
    S-->TO("@tokenizer/token")
    style H fill:#FAA,stroke:#A44,color:#000
    style O fill:#CCC,stroke:#888,color:#000
```

[@tokenizer/s3](https://github.com/Borewit/tokenizer-s3) is not a dependency: it reads files from S3, based on the same `@tokenizer/range`.

Direct dependencies and their roles (see [package.json](package.json) for versions):

| Dependency | Role |
| --- | --- |
| [@tokenizer/range](https://github.com/Borewit/tokenizer-range) | Random access, by requesting and caching ranges of the file. |
| [strtok3](https://github.com/Borewit/strtok3) | Tokenizer interfaces. |
| [obug](https://github.com/sxzz/obug) | Debug logging. |

Requests are sent with the global `fetch`, or with your own `fetch` function.

## Licence

[MIT License](LICENSE.txt)
