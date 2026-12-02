import { randomBytes } from 'node:crypto';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

// Credentials come from AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY through the SDK's default chain.
// S3_ENDPOINT points at an S3-compatible server (MinIO) for local runs.
let client: S3Client | undefined;
const s3 = () =>
  (client ??= new S3Client({
    region: process.env.AWS_REGION || 'us-east-1',
    ...(process.env.S3_ENDPOINT ? { endpoint: process.env.S3_ENDPOINT, forcePathStyle: true } : {})
  }));

/** The public URL of an image stored under `key`, for example `series/saga-1a2b3c4d.jpg`. */
export const imageUrl = (key?: string) => {
  if (!key || !process.env.IMAGE_BASE_URL) return undefined;
  return new URL(key.split('/').map(encodeURIComponent).join('/'), process.env.IMAGE_BASE_URL).href;
};

/** The image type from its first bytes; the browser's declared type isn't trusted. */
export const sniffImageType = (bytes: Buffer): 'jpg' | 'png' | 'webp' | undefined => {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP')
    return 'webp';
  return undefined;
};

const CONTENT_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;

export const putObject = (bucket: string, key: string, body: Buffer, contentType: string, cacheControl?: string) =>
  s3().send(
    new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, CacheControl: cacheControl })
  );

/**
 * Stores a cover under a new key, so CDN caches never serve a stale image; returns the key.
 * Throws an error with status 415 for anything but JPEG, PNG, or WebP.
 */
export const uploadCover = async (slug: string, body: Buffer) => {
  const ext = sniffImageType(body);
  if (!ext) throw Object.assign(new Error('Covers must be JPEG, PNG, or WebP'), { status: 415 });
  if (!process.env.AWS_S3_BUCKET_NAME) {
    throw Object.assign(new Error("Cover uploads aren't configured (AWS_S3_BUCKET_NAME is unset)"), { status: 503 });
  }
  const key = `series/${slug}-${randomBytes(4).toString('hex')}.${ext}`;
  await putObject(
    process.env.AWS_S3_BUCKET_NAME as string,
    key,
    body,
    CONTENT_TYPES[ext],
    'public, max-age=31536000, immutable'
  );
  return key;
};
