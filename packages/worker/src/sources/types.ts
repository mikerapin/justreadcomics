import type { ServiceSlug, Terms } from '@justreadcomics/common/dist/catalog.js';
import type {
  AvailabilityRecord,
  FailureType,
} from '@justreadcomics/shared-node/dist/model/catalog.js';
import type { Page } from 'puppeteer';

/** One series as a service lists it. */
export interface CatalogEntry {
  nativeId: string;
  url: string;
  title?: string;
  startYear?: number;
  publisher?: string;
  terms?: Terms[];
  issuesAvailable?: number;
  issuesTotal?: number;
}

/** What a volume looks like to an adapter. */
export interface VolumeRef {
  id: string;
  title: string;
  titleKey: string;
  startYear?: number;
  /** Set once the worker has tried to read this volume's year from its series page. */
  startYearCheckedAt?: Date;
  /** A failed read of the series page: not tried again before this. */
  startYearRetryAfter?: Date;
  endYear?: number;
  publisher?: string;
  /** This service's current entry, if any. */
  current?: AvailabilityRecord;
}

export interface FetchedPage {
  url: string;
  status: number;
  body: string;
  contentType: string;
}

/** The last page a source fetched or rendered, kept so a failure can save what the source saw. */
export interface LastPage {
  url: string;
  body?: string;
  screenshot?: Uint8Array;
}

export interface SourceContext {
  last?: LastPage;
  /**
   * Plain HTTP GET with timeouts, per-host pacing, robots.txt, and an honest User-Agent. Put
   * credentials in `headers`, never the URL: URLs end up in the failure log.
   */
  fetchPage(url: string, headers?: Record<string, string>): Promise<FetchedPage>;
  /** Renders a page in headless Chrome and returns its HTML; for sites that build pages in JavaScript. */
  renderPage(
    url: string,
    waitFor: (page: Page) => Promise<unknown>,
    options?: { capMs?: number }
  ): Promise<FetchedPage>;
}

/**
 * A catalog source lists everything the service carries (a sitemap, an index), and the run
 * matches each entry to a volume. A listing that completes cleanly also tells us what's gone.
 */
export interface CatalogSource {
  kind: 'catalog';
  service: ServiceSlug;
  /** Hours between full runs. */
  intervalHours: number;
  /** Honor robots.txt Disallow rules (Crawl-delay is always honored). */
  respectRobots: boolean;
  /** Minimum gap between requests to the source's host; defaults to 2 s. */
  minDelayMs?: number;
  /**
   * Add series JRC doesn't have yet: a listing with no volume of a similar title starting within a
   * year of it becomes a new volume (`isNewVolume`). Other uncertain matches still go to review.
   */
  addsUnmatched?: boolean;
  /**
   * Only confirm series JRC already has: an entry whose title matches no volume is skipped (never
   * described), and an uncertain match is dropped, never reviewed or added. For big catalogs that
   * are mostly outside JRC's.
   */
  knownTitlesOnly?: boolean;
  /** The longest its listing may take; a run with less time left skips the source until next hour. */
  listingMs?: number;
  /** The service's stable ID inside one of its URLs, to match stored links. */
  nativeIdFromUrl?: (url: string) => string | undefined;
  list(ctx: SourceContext): AsyncIterable<CatalogEntry>;
  /**
   * For a listing not yet linked by the service's ID: reads the service's own page for it, for a
   * better title and year than the listing gives. Undefined when the page is gone: the run skips
   * the entry (still counted as listed, never matched or reviewed).
   */
  describe?(entry: CatalogEntry, ctx: SourceContext): Promise<CatalogEntry | undefined>;
}

/**
 * A lookup source answers "does the service carry this volume?" one volume at a time (a search
 * API). Each run checks the volumes it checked longest ago, up to `perRun`.
 */
export interface LookupSource {
  kind: 'lookup';
  service: ServiceSlug;
  intervalHours: number;
  respectRobots: boolean;
  minDelayMs?: number;
  perRun: number;
  lookup(ctx: SourceContext, volume: VolumeRef): Promise<LookupResult>;
}

export type LookupResult =
  /** Only when sure the entry is this volume; anything less is inconclusive. */
  | { outcome: 'found'; entry: CatalogEntry }
  | { outcome: 'not_found' }
  /** No sure answer (a capped result list, an unsure match); availability stays as is. */
  | { outcome: 'inconclusive'; reason: string };

export type Source = CatalogSource | LookupSource;

/** Thrown by adapters when a page isn't shaped the way the adapter expects. */
export class PageChangedError extends Error {
  readonly failureType: FailureType = 'page_changed';
  constructor(message: string) {
    super(message);
    this.name = 'PageChangedError';
  }
}

export class BlockedError extends Error {
  readonly failureType: FailureType = 'blocked';
  constructor(message: string) {
    super(message);
    this.name = 'BlockedError';
  }
}

export class HttpStatusError extends Error {
  readonly failureType: FailureType = 'http_error';
  constructor(
    public status: number,
    public url: string,
    public body?: string
  ) {
    super(`HTTP ${status} from ${url}`);
    this.name = 'HttpStatusError';
  }
}
