// Set VITE_API_URL at build time to point a build somewhere else (staging, previews).
export const getBaseUrl = () =>
  import.meta.env.VITE_API_URL || (import.meta.env.PROD ? 'https://api.justreadcomics.com' : 'http://localhost:8090');
