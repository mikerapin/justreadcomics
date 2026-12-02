// Proves Chrome launches and renders in this environment. CI runs it inside the worker image,
// so a Puppeteer bump without the matching Chrome fails the build, not production.
import { withBrowser, withPage } from './browser.js';

const html = '<title>jrc</title><main><h1 id="ok">launch ok</h1></main>';
const text = await withBrowser(browser =>
  withPage(browser, async page => {
    await page.goto(`data:text/html,${encodeURIComponent(html)}`);
    return page.$eval('#ok', el => el.textContent);
  })
);
if (text !== 'launch ok') throw new Error(`Unexpected page text: ${text}`);
console.log('launch ok');
