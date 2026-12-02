import { logWarn } from '@justreadcomics/shared-node/dist/util/logger.js';
import puppeteer, { type Browser, type Page } from 'puppeteer';

export const PAGE_TIMEOUT_MS = 15_000;
export const ITEM_CAP_MS = 60_000;
const CLOSE_TIMEOUT_MS = 5_000;

export class ItemTimeoutError extends Error {
  constructor(ms: number) {
    super(`Item exceeded ${ms} ms`);
    this.name = 'ItemTimeoutError';
  }
}

// chrome-headless-shell, the build the pinned Puppeteer names, run by a non-root user with
// Chrome's sandbox. CHROME_NO_SANDBOX=1 turns the sandbox off for hosts known not to support it.
export const launchOptions = (noSandbox = process.env.CHROME_NO_SANDBOX === '1') => ({
  headless: 'shell' as const,
  args: ['--disable-dev-shm-usage', ...(noSandbox ? ['--no-sandbox'] : [])],
  timeout: 30_000,
  protocolTimeout: 30_000,
});

// Some container hosts block the user namespaces Chrome's sandbox needs. Rather than fail every
// run, retry once without it and say so in the log.
export const launch = async () => {
  try {
    return await puppeteer.launch(launchOptions());
  } catch (err) {
    if (!/No usable sandbox/i.test(String(err))) throw err;
    logWarn('Chrome has no usable sandbox here; launching with --no-sandbox');
    return puppeteer.launch(launchOptions(true));
  }
};

export const closeBrowser = async (browser: Browser) => {
  let timer: NodeJS.Timeout | undefined;
  const closed = await Promise.race([
    browser.close().then(
      () => true,
      () => false
    ),
    new Promise<false>(resolve => {
      timer = setTimeout(resolve, CLOSE_TIMEOUT_MS, false);
    }),
  ]);
  clearTimeout(timer);
  if (!closed) browser.process()?.kill('SIGKILL');
};

/**
 * Launches one browser, runs `fn`, and always closes it. If close doesn't finish within 5 s,
 * Chrome gets SIGKILL.
 */
export const withBrowser = async <T>(fn: (browser: Browser) => Promise<T>): Promise<T> => {
  const browser = await launch();
  try {
    return await fn(browser);
  } finally {
    await closeBrowser(browser);
  }
};

/**
 * Opens a page with bounded waits and no images, fonts, or media, runs `fn` with an overall cap,
 * and always closes the page.
 */
export const withPage = async <T>(
  browser: Browser,
  fn: (page: Page) => Promise<T>,
  capMs = ITEM_CAP_MS
): Promise<T> => {
  const page = await browser.newPage();
  let timer: NodeJS.Timeout | undefined;
  try {
    page.setDefaultTimeout(PAGE_TIMEOUT_MS);
    page.setDefaultNavigationTimeout(PAGE_TIMEOUT_MS);
    await page.setRequestInterception(true);
    page.on('request', req => {
      if (req.isInterceptResolutionHandled()) return;
      if (['image', 'font', 'media'].includes(req.resourceType())) void req.abort();
      else void req.continue();
    });
    const cap = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ItemTimeoutError(capMs)), capMs);
    });
    return await Promise.race([fn(page), cap]);
  } finally {
    clearTimeout(timer);
    await page.close().catch(() => undefined);
  }
};
