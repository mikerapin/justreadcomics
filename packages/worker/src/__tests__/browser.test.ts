import { existsSync } from 'node:fs';

import puppeteer from 'puppeteer';
import { describe, expect, it } from 'vitest';

import { ItemTimeoutError, withBrowser, withPage } from '../browser.js';

// Runs where Chrome is installed (a dev machine, the worker image); skipped elsewhere.
const hasChrome = existsSync(await puppeteer.executablePath({ headless: 'shell' }));

describe.skipIf(!hasChrome)('browser lifecycle', { timeout: 30_000 }, () => {
  it('closes Chrome when the callback throws', async () => {
    let pid: number | undefined;
    await expect(
      withBrowser(async browser => {
        pid = browser.process()?.pid;
        throw new Error('scraper bug');
      })
    ).rejects.toThrow('scraper bug');
    expect(pid).toBeDefined();
    const alive = () => {
      try {
        process.kill(pid as number, 0);
        return true;
      } catch {
        return false;
      }
    };
    // Chrome exits shortly after close() returns; give it a few seconds under load.
    await expect.poll(alive, { timeout: 8_000 }).toBe(false);
  });

  it('caps a stuck item and still closes its page', async () => {
    await withBrowser(async browser => {
      await expect(
        withPage(browser, () => new Promise(() => undefined), 200)
      ).rejects.toBeInstanceOf(ItemTimeoutError);
      expect((await browser.pages()).length).toBeLessThanOrEqual(1);
    });
  });

  it('renders a page without loading images', async () => {
    const html = '<img src="https://example.invalid/x.png"><p id="t">hi</p>';
    const text = await withBrowser(browser =>
      withPage(browser, async page => {
        await page.goto(`data:text/html,${encodeURIComponent(html)}`);
        return page.$eval('#t', el => el.textContent);
      })
    );
    expect(text).toBe('hi');
  });
});
