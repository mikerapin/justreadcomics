import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config';

describe('loadConfig', () => {
  let root: string;
  const saved = { ...process.env };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'jrc-config-'));
    writeFileSync(join(root, 'nx.json'), '{}');
    mkdirSync(join(root, 'packages', 'server'), { recursive: true });
    process.env.NODE_ENV = 'test';
    delete process.env.JRC_A;
    delete process.env.JRC_B;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it('loads .env.<NODE_ENV> from the repo root when started in a package folder', () => {
    writeFileSync(join(root, '.env.test'), 'JRC_A=one\nJRC_B=$2b$10$hash\n');
    loadConfig(['JRC_A', 'JRC_B'], join(root, 'packages', 'server'));
    expect(process.env.JRC_A).toBe('one');
    expect(process.env.JRC_B).toBe('$2b$10$hash');
  });

  it('keeps values already in the environment', () => {
    writeFileSync(join(root, '.env.test'), 'JRC_A=file\n');
    process.env.JRC_A = 'host';
    loadConfig(['JRC_A'], root);
    expect(process.env.JRC_A).toBe('host');
  });

  it('runs without a file and names every missing key', () => {
    expect(() => loadConfig(['JRC_A', 'JRC_B'], root)).toThrow('Missing required environment variables: JRC_A, JRC_B');
  });
});
