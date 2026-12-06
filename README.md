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

Since version 0.10.0 the declared result is an `IRandomAccessTokenizer` instead of an `ITokenizer`.
A function replacing `makeTokenizer`, in a test for example, has to be declared as returning `Promise<IRandomAccessTokenizer>` as well.

Tokenizer options, see [@tokenizer/range](https://github.com/Borewit/tokenizer-range#usage):

* `abortSignal`, `AbortSignal`. Cancels the HTTP requests of the tokenizer. Use `AbortSignal.timeout(ms)` for a timeout.
* `avoidHeadRequests`, `boolean`, default value is `false`. Determine the file size with a range request instead of a HEAD request.
* `initialChunkSize`, `number`, default value is `4096`. Size of the range request used to determine the file size.
* `minimumChunkSize`, `number`, default value is `1024`. Minimum number of bytes downloaded per request.

HTTP client options:

* `resolveUrl`, `boolean`, default value is `false`. Send the requests following the first one directly to the URL the first request was redirected to.

### Example

```js
import { parseFromTokenizer } from 'music-metadata';
import { makeTokenizer } from '@tokenizer/http';

const audioTrackUrl = 'https://test-audio.netlify.app/Various%20Artists%20-%202009%20-%20netBloc%20Vol%2024_%20tiuqottigeloot%20%5BMP3-V2%5D/01%20-%20Diablo%20Swing%20Orchestra%20-%20Heroines.mp3';

const httpTokenizer = await makeTokenizer(audioTrackUrl, { abortSignal: AbortSignal.timeout(10_000) });
const metadata = await parseFromTokenizer(httpTokenizer);
console.log('metadata:', metadata);
```

## Server requirements

The server needs to send the following headers:

| HTTP header-| Value |
|-------------|-------|
| [Access-Control-Allow-Origin](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Access-Control-Allow-Origin)     | "*"                             |
| [Access-Control-Allow-Methods](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Access-Control-Allow-Methods)   | "GET,HEAD,OPTIONS"              |
| [Access-Control-Allow-Headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Access-Control-Allow-Headers)   | "Content-Type, Range"           |
| [Access-Control-Expose-Headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Access-Control-Expose-Headers) | "Content-Length, Content-Range" |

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

![dependency graph](https://i.imgur.com/35dN4si.png)

## Licence

[MIT License](LICENSE.txt)
