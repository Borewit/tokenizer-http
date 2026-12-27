import type { TestProject } from 'vitest/node';
import { RangeServer } from '../range-server.js';
import { fileData } from './file-data.js';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Origin of a server which exposes `Content-Range` */
    exposed: string;
    /** Origin of a server which does not expose `Content-Range` */
    hidden: string;
  }
}

const allowOrigin = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Range'
};

/**
 * Start two servers in Node.js, both of another origin than the page which runs the tests
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const exposed = new RangeServer(fileData, 'audio/mpeg', {
    ...allowOrigin,
    'Access-Control-Expose-Headers': 'Content-Range'
  });
  const hidden = new RangeServer(fileData, 'audio/mpeg', allowOrigin);
  await Promise.all([exposed.start(), hidden.start()]);
  exposed.redirectTarget = hidden.url('/file');
  project.provide('exposed', exposed.origin);
  project.provide('hidden', hidden.origin);
  return async () => {
    await Promise.all([exposed.stop(), hidden.stop()]);
  };
}
