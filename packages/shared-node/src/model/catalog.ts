import { model, models, Model, Schema, Types } from 'mongoose';
/* eslint-disable @typescript-eslint/no-explicit-any -- schema definitions are untyped on purpose; see the record types */
import { Availability, Credit, SERVICE_SLUGS, ServiceSlug } from '@justreadcomics/common/dist/catalog';

// Stored shapes. Explicit, because Mongoose's schema type inference runs tsc out of memory here.
export type AvailabilityRecord = Omit<Availability, 'firstSeenAt' | 'lastCheckedAt' | 'lastFoundAt'> & {
  firstSeenAt: Date;
  lastCheckedAt?: Date;
  lastFoundAt?: Date;
};
export interface VolumeRecord {
  _id: Types.ObjectId;
  title: string;
  titleKey: string;
  slug: string;
  startYear?: number;
  /** When the worker last tried to read this volume's start year from its series page; once is enough. */
  startYearCheckedAt?: Date;
  /** A failed read of the series page: the worker doesn't try again before this. */
  startYearRetryAfter?: Date;
  endYear?: number;
  publisher?: string;
  legacyName?: string;
  searchText: string;
  description?: string;
  credits?: Credit[];
  coverKey?: string;
  publisherPage?: { url: string; nativeId?: string };
  availability: Partial<Record<ServiceSlug, AvailabilityRecord>>;
  /** When each lookup source last checked this volume, found or not; drives the rotation. */
  lastChecked?: Partial<Record<ServiceSlug, Date>>;
  checkRequestedAt?: Date;
  /** When each lookup source last tried this volume for an admin's check request, whatever came of it. */
  checkAttempted?: Partial<Record<ServiceSlug, Date>>;
  createdAt: Date;
  updatedAt: Date;
}
export type FailureType =
  | 'timeout'
  | 'missing_element'
  | 'blocked'
  | 'browser_crash'
  | 'page_changed'
  | 'wrong_match'
  | 'http_error'
  | 'other';
export interface CheckRecord {
  _id: Types.ObjectId;
  at: Date;
  service: string;
  volumeId?: Types.ObjectId;
  url?: string;
  step: 'robots' | 'fetch' | 'launch' | 'render' | 'extract' | 'match' | 'write';
  outcome: 'found' | 'not_found' | 'failed' | 'skipped';
  failureType?: FailureType;
  signature?: string;
  message?: string;
  durationMs?: number;
  codeVersion?: string;
  artifacts?: { html?: string; screenshot?: string };
  change?: { before: unknown; after: unknown };
}
export interface ReviewItemRecord {
  _id: Types.ObjectId;
  kind: 'new_match' | 'identity' | 'user_report';
  status: 'pending' | 'accepted' | 'rejected';
  service?: string;
  volumeId?: Types.ObjectId;
  checkId?: Types.ObjectId;
  proposed: Record<string, unknown>;
  note?: string;
  reviewedAt?: Date;
  reviewedBy?: string;
  rejectReason?: string;
  createdAt: Date;
  updatedAt: Date;
}
export interface JobRecord {
  _id: string;
  intervalHours?: number;
  leaseUntil?: Date;
  lastRunAt?: Date;
  lastSuccessAt?: Date;
  lastError?: string;
  /** A listing that shrank past the guard: its size, and how many runs in a row have seen about that size. */
  shrinkSize?: number;
  shrinkRuns?: number;
  /** Consecutive runs a site blocked us on. At 2 the source is paused: `pausedAt` set, skipped until cleared by hand. */
  blockedRuns?: number;
  /** The last run was cut short by the time budget or a shutdown, not by a failure. */
  cutOff?: boolean;
  pausedAt?: Date;
  pausedReason?: string;
  stats?: Record<string, unknown>;
}

// The catalog in database `jrc` (DATABASE_NAME). `strict: 'throw'` rejects unknown fields, so code
// that still writes the 2023 shape (a `services` array) fails loudly instead of storing it.

const availabilitySchema: Schema<any> = new Schema<any>(
  {
    status: { type: String, enum: ['listed', 'removed', 'unverified'], required: true },
    terms: { type: [{ type: String, enum: ['free', 'subscription', 'library', 'purchase'] }], default: [] },
    coverage: { type: String, enum: ['full', 'partial', 'unknown'], default: 'unknown' },
    issuesAvailable: Number,
    issuesTotal: Number,
    url: { type: String, required: true },
    nativeId: String,
    source: { type: String, enum: ['legacy-2023', 'check', 'review'], required: true },
    firstSeenAt: { type: Date, required: true },
    lastCheckedAt: Date,
    lastFoundAt: Date,
    missedChecks: { type: Number, default: 0 }
  },
  { _id: false, strict: 'throw' }
);

const volumeSchema: Schema<any> = new Schema<any>(
  {
    title: { type: String, required: true },
    titleKey: { type: String, required: true, index: true },
    slug: { type: String, required: true },
    startYear: Number,
    startYearCheckedAt: Date,
    startYearRetryAfter: Date,
    endYear: Number,
    publisher: String,
    legacyName: String,
    // Lowercased title, legacy name, and publisher: what search matches against.
    searchText: { type: String, required: true },
    description: String,
    credits: { type: [{ name: String, role: String, _id: false }], default: undefined },
    coverKey: String,
    publisherPage: { type: new Schema({ url: { type: String, required: true }, nativeId: String }, { _id: false }) },
    // One path per known service, so an unknown slug is rejected too.
    availability: {
      type: new Schema(Object.fromEntries(SERVICE_SLUGS.map((slug) => [slug, { type: availabilitySchema }])), {
        _id: false,
        strict: 'throw'
      }),
      default: () => ({})
    },
    lastChecked: {
      type: new Schema(Object.fromEntries(SERVICE_SLUGS.map((slug) => [slug, Date])), { _id: false, strict: 'throw' }),
      default: undefined
    },
    checkAttempted: {
      type: new Schema(Object.fromEntries(SERVICE_SLUGS.map((slug) => [slug, Date])), { _id: false, strict: 'throw' }),
      default: undefined
    },
    checkRequestedAt: Date
  },
  { timestamps: true, strict: 'throw', collection: 'volumes' }
);

// Matching a service listing to a volume looks up title key plus start year.
volumeSchema.index({ titleKey: 1, startYear: 1 });

const checkSchema: Schema<any> = new Schema<any>(
  {
    at: { type: Date, default: () => new Date() },
    service: { type: String, required: true },
    volumeId: Types.ObjectId,
    url: String,
    step: { type: String, enum: ['robots', 'fetch', 'launch', 'render', 'extract', 'match', 'write'], required: true },
    outcome: { type: String, enum: ['found', 'not_found', 'failed', 'skipped'], required: true },
    failureType: {
      type: String,
      enum: [
        'timeout',
        'missing_element',
        'blocked',
        'browser_crash',
        'page_changed',
        'wrong_match',
        'http_error',
        'other'
      ]
    },
    // Groups repeats of one failure: service + step + type + a normalized message.
    signature: String,
    message: String,
    durationMs: Number,
    codeVersion: String,
    artifacts: { type: new Schema({ html: String, screenshot: String }, { _id: false }) },
    // Set when the check changed an availability entry.
    change: { type: new Schema({ before: Schema.Types.Mixed, after: Schema.Types.Mixed }, { _id: false }) }
  },
  { collection: 'checks', strict: 'throw' }
);
// Checks are the failure log and the success-rate source; 60 days is plenty for both.
checkSchema.index({ at: 1 }, { expireAfterSeconds: 60 * 24 * 3600 });
checkSchema.index({ service: 1, at: -1 });

const reviewItemSchema: Schema<any> = new Schema<any>(
  {
    kind: { type: String, enum: ['new_match', 'identity', 'user_report'], required: true },
    status: { type: String, enum: ['pending', 'accepted', 'rejected'], default: 'pending' },
    service: String,
    volumeId: Types.ObjectId,
    checkId: Types.ObjectId,
    // What a check or a reader proposes, for example a listing to attach to a volume.
    proposed: { type: Schema.Types.Mixed, required: true },
    note: String,
    reviewedAt: Date,
    reviewedBy: String,
    rejectReason: String
  },
  { timestamps: true, collection: 'review_items', strict: 'throw' }
);
reviewItemSchema.index({ status: 1, createdAt: -1 });
// One pending item per listing, so repeated checks don't pile up duplicates.
reviewItemSchema.index(
  { kind: 1, service: 1, 'proposed.nativeId': 1 },
  { unique: true, partialFilterExpression: { status: 'pending', 'proposed.nativeId': { $exists: true } } }
);

const jobSchema: Schema<any> = new Schema<any>(
  {
    _id: { type: String, required: true },
    intervalHours: Number,
    leaseUntil: Date,
    lastRunAt: Date,
    lastSuccessAt: Date,
    lastError: String,
    shrinkSize: Number,
    shrinkRuns: Number,
    blockedRuns: Number,
    cutOff: Boolean,
    pausedAt: Date,
    pausedReason: String,
    stats: Schema.Types.Mixed
  },
  { collection: 'jobs', strict: 'throw' }
);

// Written out per model: a generic helper over Model<T> runs tsc out of memory.
export const volumeModel = (models.Volume as Model<VolumeRecord>) || model<VolumeRecord>('Volume', volumeSchema);
export const checkModel = (models.Check as Model<CheckRecord>) || model<CheckRecord>('Check', checkSchema);
export const reviewItemModel =
  (models.ReviewItem as Model<ReviewItemRecord>) || model<ReviewItemRecord>('ReviewItem', reviewItemSchema);
export const jobModel = (models.Job as Model<JobRecord>) || model<JobRecord>('Job', jobSchema);
