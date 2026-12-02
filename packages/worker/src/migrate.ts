// One-time move of the 2023 catalog (database `justreadcomics`) into the new shape (DATABASE_NAME,
// normally `jrc`). Reads the old documents with the raw driver, so Mongoose defaults can't hide the
// legacy `id` on links (DM-1), and validates every new document before writing anything.
//
//   node packages/worker/dist/migrate.js                      dry run: report only
//   node packages/worker/dist/migrate.js --write              write into an empty target
//   node packages/worker/dist/migrate.js --write --replace    replace the target's volumes
//
// Rollback is pointing DATABASE_NAME back at `justreadcomics`; the source is never written.
import { pathToFileURL } from 'node:url';

import {
  parseVolumeName,
  searchWords,
  toSlug,
  toTitleKey,
  type ServiceSlug,
} from '@justreadcomics/common/dist/catalog.js';
import { loadConfig } from '@justreadcomics/shared-node/dist/config.js';
import mongoose from 'mongoose';

const LEGACY_SERVICES: Record<
  string,
  { publisher?: string; slug?: ServiceSlug; publisherSite?: boolean }
> = {
  '65314ab18afab97567984de1': { publisher: 'Marvel', publisherSite: true }, // Marvel Unlimited, closed 2026-12-28
  '65314bb94223c7aefc0027ce': { publisher: 'DC', slug: 'dc-universe-infinite' },
  '653afb1e23027c9826267cb8': { publisher: 'Image', publisherSite: true }, // imagecomics.com links out to stores
  '652ea8fd905191bc5f8c34bd': { slug: 'kindle' },
  '6540713a8519e326e33a8a11': { slug: 'kindle-unlimited' },
  '6532a93c7ee624784681ce23': { slug: 'hoopla' },
  '65557e9375b6fa18b0f413bb': { slug: 'viz' },
};

const COVER_HOSTS = [
  'https://justreadcomics.s3.amazonaws.com/',
  'https://www.justreadcomics.com/',
  'https://justreadcomics.com/',
];

interface LegacyLink {
  _id?: unknown;
  id?: unknown;
  seriesServiceUrl?: string;
  lastScan?: string | Date | null;
}
interface LegacySeries {
  _id: mongoose.Types.ObjectId;
  seriesName: string;
  description?: string;
  image?: string;
  credits?: { name?: string; role?: string }[];
  services?: LegacyLink[];
  createdAt?: Date;
}

const toDate = (value: unknown) => {
  const date = value ? new Date(value as string) : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
};

export const coverKeyFromUrl = (url?: string) => {
  if (!url) return undefined;
  const host = COVER_HOSTS.find(h => url.startsWith(h));
  return host ? decodeURIComponent(url.slice(host.length)) : undefined;
};

export const migrateSeries = (
  doc: LegacySeries,
  migratedAt: Date,
  counts: Record<string, number>
) => {
  const bump = (key: string) => (counts[key] = (counts[key] ?? 0) + 1);
  const { title, startYear, endYear } = parseVolumeName(doc.seriesName);
  bump(startYear ? 'names.withYear' : 'names.withoutYear');

  const volume: Record<string, unknown> = {
    _id: doc._id,
    title,
    titleKey: toTitleKey(title),
    slug: toSlug(title, startYear),
    legacyName: doc.seriesName,
    availability: {} as Record<string, unknown>,
    createdAt: doc.createdAt ?? migratedAt,
  };
  if (startYear) volume.startYear = startYear;
  if (endYear) volume.endYear = endYear;
  if (doc.description?.trim()) volume.description = doc.description.trim();
  const credits = (doc.credits ?? [])
    .filter(c => c?.name)
    .map(c => ({ name: c.name, role: c.role ?? '' }));
  if (credits.length) volume.credits = credits;

  const coverKey = coverKeyFromUrl(doc.image);
  if (coverKey) volume.coverKey = coverKey;
  bump(coverKey ? 'covers.kept' : doc.image ? 'covers.unknownHost' : 'covers.none');

  for (const link of doc.services ?? []) {
    bump('links.total');
    bump(link.id ? 'links.shape.id' : link._id ? 'links.shape._id' : 'links.shape.none');
    // 2023 links carry the service in `id`; two carry it in `_id`. Prefer whichever is a known service.
    const legacy =
      LEGACY_SERVICES[String(link.id ?? '')] ?? LEGACY_SERVICES[String(link._id ?? '')];
    const url = link.seriesServiceUrl?.trim();
    if (!legacy) {
      bump('links.dropped.unknownService');
      continue;
    }
    if (!url) {
      bump('links.dropped.noUrl');
      continue;
    }
    volume.publisher ??= legacy.publisher;
    if (legacy.publisherSite) {
      // Publisher catalog pages are references, not availability. One per volume: the first wins.
      if (volume.publisherPage) {
        bump('links.dropped.duplicate');
        continue;
      }
      volume.publisherPage = { url, nativeId: url.match(/\/series\/(\d+)\//)?.[1] };
      bump('links.toPublisherPage');
      continue;
    }
    const slug = legacy.slug as ServiceSlug;
    if ((volume.availability as Record<string, unknown>)[slug]) {
      bump('links.dropped.duplicate');
      continue;
    }
    const lastFound = toDate(link.lastScan);
    // The 2023 links are leads: hidden until a check confirms them.
    (volume.availability as Record<string, unknown>)[slug] = {
      status: 'unverified',
      terms: [],
      coverage: 'unknown',
      url,
      source: 'legacy-2023',
      firstSeenAt: lastFound ?? migratedAt,
      ...(lastFound ? { lastFoundAt: lastFound } : {}),
      missedChecks: 0,
    };
    bump(`links.unverified.${slug}`);
  }

  volume.searchText = searchWords(
    [title, doc.seriesName, volume.publisher].filter(Boolean).join(' ')
  ).join(' ');
  return volume;
};

const main = async () => {
  loadConfig(['DATABASE_URL']);
  const args = new Set(process.argv.slice(2));
  const from = process.env.MIGRATE_FROM || 'justreadcomics';
  const to = process.env.DATABASE_NAME || 'jrc';
  if (from === to)
    throw new Error(`Source and target are both "${from}"; set DATABASE_NAME to the new database.`);

  await mongoose.connect(process.env.DATABASE_URL as string, {
    dbName: to,
    serverSelectionTimeoutMS: 10_000,
  });
  const { volumeModel, checkModel, reviewItemModel, jobModel } = await import(
    '@justreadcomics/shared-node/dist/model/catalog.js'
  );
  const source = mongoose.connection.useDb(from).collection<LegacySeries>('comic_series');

  const counts: Record<string, number> = {};
  const migratedAt = new Date();
  const docs = [];
  for await (const doc of source.find()) {
    const volume = new volumeModel(migrateSeries(doc, migratedAt, counts));
    await volume.validate();
    docs.push(volume);
  }
  counts['volumes.source'] = await source.countDocuments();
  counts['volumes.built'] = docs.length;
  if (docs.length !== counts['volumes.source'])
    throw new Error('Built a different number of volumes than the source has');
  const linkSum = Object.entries(counts)
    .filter(([k]) => /^links\.(dropped\.|toPublisherPage|unverified\.)/.test(k))
    .reduce((sum, [, n]) => sum + n, 0);
  if (linkSum !== (counts['links.total'] ?? 0))
    throw new Error(`Accounted for ${linkSum} of ${counts['links.total']} links`);

  if (args.has('--write')) {
    const existing = await volumeModel.countDocuments();
    if (existing && !args.has('--replace'))
      throw new Error(`Target "${to}" already has ${existing} volumes; pass --replace`);
    // Write a staging collection, then swap it in, so a failed run never leaves `volumes` half
    // written. Checks, review items, and jobs are left alone.
    const db = mongoose.connection.db as NonNullable<typeof mongoose.connection.db>;
    const staging = db.collection('volumes_migrating');
    await staging.drop().catch(() => undefined);
    await staging.insertMany(
      docs.map(d => d.toObject({ depopulate: true })),
      { ordered: true }
    );
    await staging.rename('volumes', { dropTarget: true });
    await volumeModel.syncIndexes();
    await checkModel.syncIndexes();
    await reviewItemModel.syncIndexes();
    await jobModel.syncIndexes();
    counts['volumes.written'] = await volumeModel.countDocuments();
    if (counts['volumes.written'] !== docs.length) throw new Error('Write count does not match');
  }

  console.log(JSON.stringify({ from, to, wrote: args.has('--write'), counts }, null, 2));
  await mongoose.disconnect();
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(async err => {
    console.error(err);
    await mongoose.disconnect();
    process.exit(1);
  });
}
