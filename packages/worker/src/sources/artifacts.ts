import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { putObject } from '@justreadcomics/shared-node/dist/s3/s3.js';

import type { LastPage } from './types.js';

/**
 * Saves what a source saw when a check failed or needed review: the page's HTML (gzipped) and, when
 * a browser ran, a screenshot. Production writes to the private bucket CHECK_ARTIFACTS_BUCKET
 * (expired after 45 days by a lifecycle rule); local runs can use CHECK_ARTIFACTS_DIR instead.
 * Returns the stored keys, or nothing when neither is configured.
 */
export const saveArtifacts = async (
  checkId: string,
  page: LastPage | undefined,
  at = new Date()
) => {
  if (!page?.body && !page?.screenshot) return undefined;
  const bucket = process.env.CHECK_ARTIFACTS_BUCKET;
  const dir = process.env.CHECK_ARTIFACTS_DIR;
  if (!bucket && !dir) return undefined;

  const base = `checks/${at.toISOString().slice(0, 10)}/${checkId}`;
  const files: { key: string; body: Buffer; type: string; field: 'html' | 'screenshot' }[] = [];
  if (page.body)
    files.push({
      key: `${base}.html.gz`,
      body: gzipSync(page.body),
      type: 'application/gzip',
      field: 'html',
    });
  if (page.screenshot)
    files.push({
      key: `${base}.jpg`,
      body: Buffer.from(page.screenshot),
      type: 'image/jpeg',
      field: 'screenshot',
    });

  const keys: { html?: string; screenshot?: string } = {};
  for (const file of files) {
    if (bucket) {
      await putObject(bucket, file.key, file.body, file.type);
    } else {
      const path = join(dir as string, file.key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.body);
    }
    keys[file.field] = file.key;
  }
  return keys;
};
