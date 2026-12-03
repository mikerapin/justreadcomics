// The catalog's shared shapes: a series volume, the services that carry it, and the terms they
// carry it on. API responses use these; they hold plain strings, no Mongoose types, so the
// browser bundle can import them.

export type Terms = 'free' | 'subscription' | 'library' | 'purchase';

export interface ServiceDef {
  slug: string;
  name: string;
  siteUrl: string;
  /** Terms a listing on this service implies unless the check says otherwise. */
  defaultTerms: Terms[];
  logo?: string;
}

// Adding a service is a code change: availability keys must be one of these slugs.
export const SERVICES = [
  {
    slug: 'marvel-comics-app',
    name: 'Marvel Comics app',
    siteUrl: 'https://www.marvelcomicsapp.com',
    defaultTerms: ['subscription']
  },
  {
    slug: 'dc-universe-infinite',
    name: 'DC Universe Infinite',
    siteUrl: 'https://www.dcuniverseinfinite.com',
    defaultTerms: ['subscription'],
    logo: '/img/services/dcuniverse.svg'
  },
  {
    slug: 'kindle',
    name: 'Kindle Store',
    siteUrl: 'https://www.amazon.com/kindle-dbs/storefront',
    defaultTerms: ['purchase'],
    logo: '/img/services/amazon.svg'
  },
  {
    slug: 'kindle-unlimited',
    name: 'Kindle Unlimited and comiXology Unlimited',
    siteUrl: 'https://www.amazon.com/kindle-dbs/hz/subscribe/ku',
    defaultTerms: ['subscription'],
    logo: '/img/services/amazon.svg'
  },
  {
    slug: 'hoopla',
    name: 'Hoopla',
    siteUrl: 'https://www.hoopladigital.com',
    defaultTerms: ['library'],
    logo: '/img/services/hoopla.png'
  },
  { slug: 'libby', name: 'Libby', siteUrl: 'https://libbyapp.com', defaultTerms: ['library'] },
  {
    slug: 'google-play-books',
    name: 'Google Play Books',
    siteUrl: 'https://play.google.com/store/books',
    defaultTerms: ['purchase']
  },
  { slug: 'apple-books', name: 'Apple Books', siteUrl: 'https://books.apple.com', defaultTerms: ['purchase'] },
  {
    slug: 'viz',
    name: 'VIZ Manga and Shonen Jump',
    siteUrl: 'https://www.viz.com',
    defaultTerms: ['subscription'],
    logo: '/img/services/viz.png'
  },
  { slug: 'webtoon', name: 'WEBTOON', siteUrl: 'https://www.webtoons.com', defaultTerms: ['free'] },
  { slug: 'globalcomix', name: 'GlobalComix', siteUrl: 'https://globalcomix.com', defaultTerms: ['subscription'] },
  { slug: 'sweet-shop', name: 'Sweet Shop', siteUrl: 'https://sweetshop.app', defaultTerms: ['purchase'] },
  {
    slug: 'silver-sprocket',
    name: 'Silver Sprocket',
    siteUrl: 'https://silversprocket.net',
    defaultTerms: ['purchase']
  }
] as const satisfies readonly ServiceDef[];

export type ServiceSlug = (typeof SERVICES)[number]['slug'];
export const SERVICE_SLUGS: readonly ServiceSlug[] = SERVICES.map((s) => s.slug);
export const isServiceSlug = (value: string): value is ServiceSlug =>
  (SERVICE_SLUGS as readonly string[]).includes(value);
export const getService = (slug: ServiceSlug): ServiceDef => SERVICES.find((s) => s.slug === slug) as ServiceDef;

/**
 * `listed` is shown to readers. `unverified` is a lead nobody has confirmed (the 2023 links), and
 * `removed` means a check stopped finding it. Readers never see the last two.
 */
export type AvailabilityStatus = 'listed' | 'removed' | 'unverified';
export type Coverage = 'full' | 'partial' | 'unknown';

export interface Availability {
  status: AvailabilityStatus;
  terms: Terms[];
  coverage: Coverage;
  /** Issues this service has, and the volume's total if the service shows it. */
  issuesAvailable?: number;
  issuesTotal?: number;
  url: string;
  nativeId?: string;
  source: 'legacy-2023' | 'check' | 'review';
  firstSeenAt: string;
  lastCheckedAt?: string;
  lastFoundAt?: string;
  /** Consecutive clean checks that didn't find it; two in a row mark it removed. */
  missedChecks: number;
}

export interface Credit {
  name: string;
  role: string;
}

export interface Volume {
  _id: string;
  title: string;
  /** Normalized title shared by every volume of the same title. */
  titleKey: string;
  slug: string;
  startYear?: number;
  endYear?: number;
  publisher?: string;
  /** The 2023 catalog name, kept for search and the migration's audit trail. */
  legacyName?: string;
  description?: string;
  credits?: Credit[];
  /** Object key under IMAGE_BASE_URL, for example `series/saga.jpg`. */
  coverKey?: string;
  publisherPage?: { url: string; nativeId?: string };
  availability: Partial<Record<ServiceSlug, Availability>>;
  checkRequestedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** What readers get: only `listed` entries. */
export const visibleAvailability = (volume: Pick<Volume, 'availability'>) =>
  Object.entries(volume.availability).filter(([, entry]) => entry?.status === 'listed') as [
    ServiceSlug,
    Availability
  ][];

// "Pokémon" -> "Pokemon": decompose, then drop the combining marks.
const foldAccents = (text: string) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

/** Search words: accents folded, lowercase letters and digits, everything else a separator. */
export const searchWords = (text: string) =>
  foldAccents(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

// Lowercase letters and digits only, "&" read as "and": "Batman & Robin" and "BATMAN AND ROBIN" match.
export const toTitleKey = (title: string) =>
  foldAccents(title)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '');

export const toSlug = (title: string, startYear?: number) =>
  foldAccents([title, startYear].filter(Boolean).join(' '))
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'series';

/**
 * Splits a catalog name into title and years: "Amazing Spider-Man (1999 - 2013)" gives
 * { title: 'Amazing Spider-Man', startYear: 1999, endYear: 2013 }; "BATMAN (2016-)" gives an
 * open end. Names without a trailing year range come back unchanged.
 */
export const parseVolumeName = (name: string): { title: string; startYear?: number; endYear?: number } => {
  const match = name.trim().match(/^(.*?)\s*\((\d{4})\s*(?:[-–—]\s*(\d{4})?\s*)?\)$/);
  if (!match || !match[1]) return { title: name.trim() };
  const startYear = Number(match[2]);
  const endYear = match[3] ? Number(match[3]) : undefined;
  return { title: match[1].trim(), startYear, ...(endYear ? { endYear } : {}) };
};

// API response shapes.

export interface Page<T> {
  data: T[];
  page: number;
  hasMore: boolean;
}

export interface VolumeSummary {
  id: string;
  title: string;
  slug: string;
  startYear?: number;
  endYear?: number;
  publisher?: string;
  coverUrl?: string;
  /** Services with a confirmed listing. */
  services: ServiceSlug[];
}

export interface AvailabilityView {
  service: ServiceDef;
  terms: Terms[];
  coverage: Coverage;
  issuesAvailable?: number;
  issuesTotal?: number;
  url: string;
  lastCheckedAt?: string;
}

export interface VolumeView extends VolumeSummary {
  description?: string;
  credits?: Credit[];
  publisherPage?: { url: string; nativeId?: string };
  availability: AvailabilityView[];
  /** Other volumes with the same title, oldest first. */
  otherVolumes: VolumeSummary[];
}

export interface ReviewItemView {
  id: string;
  kind: 'new_match' | 'identity' | 'user_report';
  status: 'pending' | 'accepted' | 'rejected';
  service?: string;
  volume?: VolumeSummary;
  proposed: Record<string, unknown>;
  note?: string;
  createdAt: string;
  rejectReason?: string;
}

/** "Saga (2012)", "Batman (2011 - 2016)", "Batman (2016 - )". */
export const volumeLabel = (v: Pick<VolumeSummary, 'title' | 'startYear' | 'endYear'>) =>
  v.startYear ? `${v.title} (${v.startYear}${v.endYear ? ` - ${v.endYear}` : ''})` : v.title;
