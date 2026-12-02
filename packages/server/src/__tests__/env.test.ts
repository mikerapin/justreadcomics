const HASH = '$2b$10$' + 'a'.repeat(53);
const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'mongodb://x',
  TOKEN_KEY: 'k',
  EMAIL: 'a@b.c',
  PASSWORD_HASH: HASH,
  ALLOWED_ORIGINS: 'https://www.justreadcomics.com, http://localhost:3000',
  IMAGE_BASE_URL: 'https://images.example/'
};
const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

const AWS_KEYS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_S3_BUCKET_NAME'];
const load = (overrides: Record<string, string>) => {
  process.env = { ...saved, ...base, ...overrides };
  // Ignore any AWS values in the developer's shell.
  for (const key of AWS_KEYS) delete process.env[key];
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('../env');
  });
};

describe('env checks', () => {
  it('accepts a valid config', () => {
    expect(() => load({})).not.toThrow();
  });

  it.each([['"' + HASH + '"'], ['not-a-hash'], [HASH + ' ']])('rejects PASSWORD_HASH %s', (hash) => {
    expect(() => load({ PASSWORD_HASH: hash })).toThrow(/PASSWORD_HASH/);
  });

  it.each([['*'], ['https://www.justreadcomics.com/'], ['www.justreadcomics.com']])('rejects origin %s', (origin) => {
    expect(() => load({ ALLOWED_ORIGINS: origin })).toThrow(/ALLOWED_ORIGINS/);
  });

  it('requires AWS settings in production only', () => {
    expect(() => load({ NODE_ENV: 'production' })).toThrow(/AWS_ACCESS_KEY_ID/);
  });
});

describe('IMAGE_BASE_URL', () => {
  it.each([['https://images.example'], ['images.example/']])('rejects %s', (url) => {
    expect(() => load({ IMAGE_BASE_URL: url })).toThrow(/IMAGE_BASE_URL/);
  });
});

describe('FAILURE_LOG_TOKEN_SHA256', () => {
  it('rejects a hash pasted with shasum\'s trailing " -"', () => {
    expect(() => load({ FAILURE_LOG_TOKEN_SHA256: `${'a'.repeat(64)}  -` })).toThrow(/FAILURE_LOG_TOKEN_SHA256/);
    expect(() => load({ FAILURE_LOG_TOKEN_SHA256: 'a'.repeat(64) })).not.toThrow();
  });
});
