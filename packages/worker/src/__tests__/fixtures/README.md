# Test fixtures

These are **synthetic**: written by hand from each format's public documentation and from the URLs
stored in the 2023 catalog, because this environment can't fetch the live sites. Replace each with a
saved real response (trimmed, under 20 KB) the first time the adapter runs against the live site;
the failure log saves pages for exactly that.

- `dcui-sitemap-index.xml`, `dcui-comicseries-1.xml`: the sitemap protocol (sitemaps.org).
- `itunes-search-saga.json`: the iTunes Search API's documented result fields.
- `google-books-saga.json`: the Books API v1 `volumes` resource.
- `js-rendered.html`: a page that builds its list in JavaScript, for the browser path.
