import { existsSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';

// Finds the repo root (the nearest folder up from the working directory with nx.json)
// and returns `<root>/<name>` if that file exists.
const findRootFile = (name: string, from = process.cwd()): string | undefined => {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'nx.json'))) {
      const file = join(dir, name);
      return existsSync(file) ? file : undefined;
    }
    if (dir === parse(dir).root) return undefined;
  }
};

/**
 * Loads `.env.<NODE_ENV>` from the repo root, then throws naming every required key that's
 * still unset. Values already in the environment win, so a host's secrets override the file.
 * Containers have no env file; they get everything from the host.
 */
export const loadConfig = (required: readonly string[], from?: string): void => {
  const name = `.env.${process.env.NODE_ENV || 'development'}`;
  const file = findRootFile(name, from);
  if (file) process.loadEnvFile(file);
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length) {
    const source = file ? `loaded ${file}` : `no ${name} at the repo root above ${from ?? process.cwd()}`;
    throw new Error(`Missing required environment variables: ${missing.join(', ')} (${source})`);
  }
};
