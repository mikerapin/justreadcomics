import { loadConfig } from '@justreadcomics/shared-node/dist/config';

// Imported first by server.ts, so every later module sees the loaded values.
// Image uploads need AWS only in production; local development can run without them.
loadConfig([
  'DATABASE_URL',
  'TOKEN_KEY',
  'EMAIL',
  'PASSWORD_HASH',
  'ALLOWED_ORIGINS',
  'IMAGE_BASE_URL',
  ...(process.env.NODE_ENV === 'production' ? ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_S3_BUCKET_NAME'] : [])
]);

// Values pass through three parsers (Node's env file loader, `fly secrets import`, Compose), so a
// stray quote or space is easy to introduce. Catch the ones that would fail silently later.
if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(process.env.PASSWORD_HASH as string)) {
  throw new Error('PASSWORD_HASH is not a bcrypt hash; check for quotes or spaces around the value');
}
if (!/^https?:\/\/.+\/$/.test(process.env.IMAGE_BASE_URL as string)) {
  throw new Error('IMAGE_BASE_URL must be an http(s) URL ending in "/"');
}
// Set only once the failure review is set up; when set, it must be a bare SHA-256 hex digest
// (`shasum -a 256` prints a trailing " -" that's easy to paste along).
if (process.env.FAILURE_LOG_TOKEN_SHA256 && !/^[0-9a-f]{64}$/i.test(process.env.FAILURE_LOG_TOKEN_SHA256)) {
  throw new Error('FAILURE_LOG_TOKEN_SHA256 must be 64 hex characters (the hash only, without " -")');
}
for (const origin of (process.env.ALLOWED_ORIGINS as string).split(',').map((o) => o.trim())) {
  let parsed: string | undefined;
  try {
    parsed = new URL(origin).origin;
  } catch {
    // reported below
  }
  if (parsed !== origin) throw new Error(`ALLOWED_ORIGINS entry "${origin}" must look like https://host[:port]`);
}
