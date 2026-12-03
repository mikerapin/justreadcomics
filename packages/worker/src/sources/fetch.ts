import type { Browser, Page } from 'puppeteer';

import { withPage } from '../browser.js';

import { parseRobots, type RobotsRules } from './robots.js';
import { BlockedError, HttpStatusError, type SourceContext } from './types.js';

// JRC identifies itself on every request. Nothing here changes identity, headers, or address to
// get past a block: a block is recorded as one, and the source stops for the run.
export const USER_AGENT = 'JustReadComicsBot/1.0 (+https://www.justreadcomics.com/about)';
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 10 * 1024 * 1024;

// Markers of a challenge or robot-check page, whatever status it's served with.
const CHALLENGE = /captcha|cf-chl-|challenge-platform|robot check|are you a robot|access denied/i;

export interface FetcherOptions {
  respectRobots: boolean;
  /** Minimum gap between requests to one host; robots.txt Crawl-delay can raise it. */
  minDelayMs?: number;
  getBrowser?: () => Promise<Browser>;
  sleep?: (ms: number) => Promise<void>;
}

/** Undici reports the real network failure (ENOTFOUND, ECONNRESET, a TLS error) in `cause`. */
const withCause = (err: unknown) => {
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
  const detail = cause?.code ?? cause?.message;
  if (err instanceof Error && detail && !err.message.includes(detail))
    err.message = `${err.message} (${detail})`;
  return err;
};

type Rules = RobotsRules & { unreachable?: string };
const DISALLOW_ALL = 'User-agent: *\nDisallow: /';

export const createContext = (options: FetcherOptions): SourceContext => {
  const { respectRobots, minDelayMs = 2_000, getBrowser } = options;
  const sleep = options.sleep ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)));
  const lastRequestAt = new Map<string, number>();
  const robots = new Map<string, Promise<Rules>>();

  const pace = async (host: string, delayMs: number) => {
    const wait = (lastRequestAt.get(host) ?? 0) + delayMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt.set(host, Date.now());
  };

  const rulesFor = (origin: string) => {
    if (!robots.has(origin)) {
      robots.set(
        origin,
        (async (): Promise<Rules> => {
          await pace(new URL(origin).host, minDelayMs);
          try {
            const res = await fetch(`${origin}/robots.txt`, {
              headers: { 'User-Agent': USER_AGENT },
              signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            // RFC 9309: a missing robots.txt (4xx) allows everything; a server error means
            // assume everything is disallowed.
            if (res.status >= 500)
              return {
                ...parseRobots(DISALLOW_ALL, USER_AGENT),
                unreachable: `HTTP ${res.status}`,
              };
            return parseRobots(res.ok ? await res.text() : '', USER_AGENT);
          } catch (err) {
            return {
              ...parseRobots(DISALLOW_ALL, USER_AGENT),
              unreachable: (withCause(err) as Error).message,
            };
          }
        })()
      );
    }
    return robots.get(origin) as Promise<Rules>;
  };

  const prepare = async (url: string) => {
    const { origin, host, pathname, search } = new URL(url);
    const rules = await rulesFor(origin);
    if (respectRobots && rules.unreachable)
      throw new Error(`robots.txt unreachable for ${origin} (${rules.unreachable})`);
    if (respectRobots && !rules.allows(pathname + search))
      throw new BlockedError(`robots.txt disallows ${pathname}`);
    await pace(host, Math.max(minDelayMs, rules.crawlDelayMs ?? 0));
  };

  const checkBody = (url: string, status: number, body: string, contentType = '') => {
    // Challenge pages are HTML (sometimes served as 403 or 503); an API's JSON can mention
    // "access denied" in a book description.
    if (!/json/i.test(contentType) && body.length < 50_000 && CHALLENGE.test(body)) {
      throw new BlockedError(`Challenge page at ${url} (HTTP ${status})`);
    }
    if (status === 401 || status === 403 || status === 429)
      throw new BlockedError(`HTTP ${status} from ${url}`);
    if (status >= 400) throw new HttpStatusError(status, url, body.slice(0, 2_000));
  };

  const ctx: SourceContext = {
    async fetchPage(url, headers = {}) {
      ctx.last = { url };
      await prepare(url);
      let res: Response;
      try {
        res = await fetch(url, {
          headers: {
            ...headers,
            'User-Agent': USER_AGENT,
            Accept: 'text/html,application/json,application/xml;q=0.9,*/*;q=0.8',
          },
          redirect: 'follow',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        throw withCause(err);
      }
      const declared = Number(res.headers.get('content-length'));
      if (declared > MAX_BYTES) throw new HttpStatusError(413, url);
      const body = await res.text();
      if (body.length > MAX_BYTES) throw new HttpStatusError(413, url);
      ctx.last = { url: res.url, body };
      const contentType = res.headers.get('content-type') ?? '';
      checkBody(url, res.status, body, contentType);
      return { url: res.url, status: res.status, body, contentType };
    },

    async renderPage(url, waitFor: (page: Page) => Promise<unknown>, options = {}) {
      if (!getBrowser) throw new Error('This run has no browser');
      ctx.last = { url };
      await prepare(url);
      const browser = await getBrowser();
      return withPage(
        browser,
        async page => {
          try {
            await page.setUserAgent({ userAgent: `${await browser.userAgent()} ${USER_AGENT}` });
            const res = await page.goto(url, { waitUntil: 'domcontentloaded' });
            // Check for a block before waiting for content a challenge page will never show.
            checkBody(url, res?.status() ?? 0, await page.content(), 'text/html');
            await waitFor(page);
            const body = await page.content();
            ctx.last = { url: page.url(), body };
            return { url: page.url(), status: res?.status() ?? 0, body, contentType: 'text/html' };
          } catch (err) {
            // Keep what the page showed when it failed: the failure log saves it.
            ctx.last = {
              url: page.url(),
              body: await page.content().catch(() => undefined),
              screenshot: await page
                .screenshot({ type: 'jpeg', quality: 70 })
                .catch(() => undefined),
            };
            throw err;
          }
        },
        options.capMs
      );
    },
  };
  return ctx;
};
