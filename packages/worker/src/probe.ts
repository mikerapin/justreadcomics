// Fetches pages the way the worker does (honest User-Agent, robots.txt, per-host pacing, block
// detection) and saves it, for building adapters and fixtures against the live sites.
//
//   node packages/worker/dist/probe.js <url>... [--render <css selector>] [--out <dir>] [--ignore-robots]
//   node packages/worker/dist/probe.js --source <service slug> [--out <dir>]
//
// --render loads the page in headless Chrome and waits for the selector (or for the network to go
// quiet with --render ''). Prints a JSON line per URL; each body goes to <out>/<host>/<time>-<path>.html.
// --source runs one catalog source's full listing with no database, and saves the entries as JSON.
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Browser } from 'puppeteer';

import { closeBrowser, launch } from './browser.js';
import { failureTypeOf } from './sources/classify.js';
import { createContext } from './sources/fetch.js';
import { sources } from './sources/index.js';

const args = process.argv.slice(2);
/** A flag's value; '' when the flag is followed by nothing, another flag, or the URL. */
const option = (name: string) => {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const next = args[i + 1];
  return next === undefined || next.startsWith('--') || /^https?:\/\//.test(next) ? '' : next;
};

const listSource = async (slug: string, out: string) => {
  const source = sources().find(s => s.service === slug);
  if (!source || source.kind !== 'catalog') throw new Error(`No catalog source "${slug}"`);
  let browser: Browser | undefined;
  const ctx = createContext({
    respectRobots: source.respectRobots,
    minDelayMs: source.minDelayMs,
    getBrowser: async () => (browser ??= await launch()),
  });
  const started = Date.now();
  const entries = [];
  try {
    for await (const entry of source.list(ctx)) entries.push(entry);
    const file = join(out, `${slug}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    await mkdir(out, { recursive: true });
    await writeFile(file, JSON.stringify(entries, null, 1));
    console.log(
      JSON.stringify(
        { source: slug, entries: entries.length, ms: Date.now() - started, saved: file },
        null,
        1
      )
    );
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          source: slug,
          failureType: failureTypeOf(err),
          error: String((err as Error)?.message ?? err),
          listedBeforeFailure: entries.length,
          ms: Date.now() - started,
        },
        null,
        1
      )
    );
    process.exitCode = 1;
  } finally {
    if (browser) await closeBrowser(browser);
  }
};

const main = async () => {
  const slug = option('--source');
  if (slug) return listSource(slug, option('--out') || join(tmpdir(), 'jrc-probe'));
  const urls = args.filter(a => /^https?:\/\//.test(a));
  if (!urls.length)
    throw new Error(
      'Usage: probe.js <url>... [--render <selector>] [--out <dir>] [--ignore-robots]'
    );
  const render = option('--render');
  const out = option('--out') || join(tmpdir(), 'jrc-probe');
  let browser: Browser | undefined;
  // One context for every URL: robots.txt is read once and requests keep the worker's pacing.
  const ctx = createContext({
    respectRobots: !args.includes('--ignore-robots'),
    getBrowser: async () => (browser ??= await launch()),
  });

  try {
    for (const url of urls) {
      const started = Date.now();
      try {
        const page =
          render === undefined
            ? await ctx.fetchPage(url)
            : await ctx.renderPage(url, p =>
                render ? p.waitForSelector(render) : p.waitForNetworkIdle({ idleTime: 1_000 })
              );
        const { host, pathname } = new URL(page.url);
        const file = join(
          out,
          host,
          `${new Date().toISOString().replace(/[:.]/g, '-')}-${pathname.replace(/[^\w.-]+/g, '_').slice(0, 80) || 'root'}.html`
        );
        await mkdir(join(out, host), { recursive: true });
        await writeFile(file, page.body);
        console.log(
          JSON.stringify({
            url,
            finalUrl: page.url,
            status: page.status,
            contentType: page.contentType,
            bytes: page.body.length,
            ms: Date.now() - started,
            saved: file,
          })
        );
      } catch (err) {
        console.log(
          JSON.stringify({
            url,
            failureType: failureTypeOf(err),
            error: String((err as Error)?.message ?? err),
            ms: Date.now() - started,
          })
        );
        process.exitCode = 1;
      }
    }
  } finally {
    if (browser) await closeBrowser(browser);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
