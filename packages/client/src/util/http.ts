// Set VITE_API_URL or VITE_SCRAPER_URL at build time to point a build somewhere else (staging, previews).
const pick = (override: string | undefined, production: string, development: string) =>
  override || (import.meta.env.PROD ? production : development);

export const getBaseUrl = () =>
  pick(import.meta.env.VITE_API_URL, 'https://api.justreadcomics.com', 'http://localhost:8090');

export const getScraperBaseUrl = () =>
  pick(import.meta.env.VITE_SCRAPER_URL, 'https://find.justreadcomics.com', 'http://localhost:9090');
