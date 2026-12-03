# Test fixtures

## Real

Saved from the live site and trimmed to under 20 KB.

- `marvel-app-series.html`: the Marvel Comics app's `/series` list, rendered 2026-12-03, cut to
  eight cards, images removed.

## Synthetic

Written by hand from each format's public documentation and from the URLs stored in the 2023
catalog, before sessions could reach the live sites. Replace each with a saved real response
(trimmed, under 20 KB); `node packages/worker/dist/probe.js <url>` saves one, and the failure log
saves the page of any failed check.

- `dcui-sitemap-index.xml`, `dcui-comicseries-1.xml`: the sitemap protocol (sitemaps.org).
- `itunes-search-saga.json`: the iTunes Search API's documented result fields.
- `google-books-saga.json`: the Books API v1 `volumes` resource.
- `js-rendered.html`: a page that builds its list in JavaScript, for the browser path.
