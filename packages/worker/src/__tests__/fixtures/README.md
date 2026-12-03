# Test fixtures

## Real

Saved from the live site and trimmed to under 20 KB.

- `marvel-app-series.html`: the Marvel Comics app's `/series` list, rendered 2026-12-03, cut to
  eight cards, images removed.
- `dcui-series-page.html`: a DC Universe Infinite series page (Absolute Batman), saved 2026-12-03,
  cut to its title and schema.org `ComicSeries` with one of five issues.
- `hoopla-search-saga.json`, `hoopla-search-hawkeye.json`, `hoopla-search-batman-adventures.json`:
  Hoopla's GraphQL gateway answering the adapter's comics search, saved 2026-12-03, whole (80, 38,
  and 55 results).
- `globalcomix-catalog-page.json`, `globalcomix-publisher-page.html`: one page of GlobalComix's
  publisher catalog API (Top Cow) and the publisher page that embeds it, saved 2026-12-03, cut to a
  few comics.
- `viz-shonenjump-series.html`: VIZ's Shonen Jump vault list
  (`/manga-books/shonenjump/section/free-chapters`), saved 2026-12-03, cut to four series.

## Synthetic

Written by hand from each format's public documentation and from the URLs stored in the 2023
catalog, before sessions could reach the live sites. Replace each with a saved real response
(trimmed, under 20 KB); `node packages/worker/dist/probe.js <url>` saves one, and the failure log
saves the page of any failed check.

- `dcui-sitemap-index.xml`, `dcui-comicseries-1.xml`: the sitemap protocol (sitemaps.org). The live
  sitemap matched this shape on 2026-12-03.
- `itunes-search-saga.json`: the iTunes Search API's documented result fields.
- `google-books-saga.json`: the Books API v1 `volumes` resource.
- `js-rendered.html`: a page that builds its list in JavaScript, for the browser path.
