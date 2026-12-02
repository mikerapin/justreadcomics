import express, { Request, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import {
  isServiceSlug,
  Page,
  parseVolumeName,
  ReviewItemView,
  searchWords,
  toSlug,
  toTitleKey
} from '@justreadcomics/common/dist/catalog';
import { logError } from '@justreadcomics/shared-node/dist/util/logger';
import { entryWhenFound, Listing } from '@justreadcomics/shared-node/dist/catalog/availability';
import { AuthClaims, adminOnly } from '@justreadcomics/shared-node/dist/middleware/auth';
import {
  checkModel,
  CheckRecord,
  reviewItemModel,
  ReviewItemRecord,
  volumeModel,
  VolumeRecord
} from '@justreadcomics/shared-node/dist/model/catalog';
import { HttpError } from '../http-error';
import { toSummary } from '../views';

// The admin review queue: uncertain matches from checks, and reader reports.
export const reviewRouter = express.Router();
reviewRouter.use(adminOnly);

const PAGE_SIZE = 50;
const STATUSES = ['pending', 'accepted', 'rejected'];

// Moves a pending item to its final status in one atomic step, so a double click or two admins
// can't both act on it. Returns the item as it was before the claim.
const claim = async (id: string, update: Partial<ReviewItemRecord>) => {
  if (!isValidObjectId(id)) throw new HttpError(404, 'No such review item');
  const item = await reviewItemModel
    .findOneAndUpdate({ _id: id, status: 'pending' }, { $set: { ...update, reviewedAt: new Date() } })
    .lean<ReviewItemRecord>();
  if (item) return item;
  const existing = await reviewItemModel.findById(id).lean<ReviewItemRecord>();
  throw existing ? new HttpError(409, `Already ${existing.status}`) : new HttpError(404, 'No such review item');
};

// If applying a claimed item fails, put it back in the queue.
const unclaim = (id: ReviewItemRecord['_id']) =>
  reviewItemModel.updateOne(
    { _id: id },
    { $set: { status: 'pending' }, $unset: { reviewedAt: '', reviewedBy: '', rejectReason: '' } }
  );

reviewRouter.get('/', async (req: Request, res: Response<Page<ReviewItemView>>) => {
  const status = STATUSES.includes(String(req.query.status)) ? String(req.query.status) : 'pending';
  const page = Math.max(0, Number(req.query.page) || 0);
  const items = await reviewItemModel
    .find({ status })
    .sort({ createdAt: -1 })
    .skip(page * PAGE_SIZE)
    .limit(PAGE_SIZE + 1)
    .lean<ReviewItemRecord[]>();
  const volumes = await volumeModel
    .find({ _id: { $in: items.map((i) => i.volumeId).filter(Boolean) } })
    .lean<VolumeRecord[]>();
  const byId = new Map(volumes.map((v) => [String(v._id), v]));
  res.json({
    data: items.slice(0, PAGE_SIZE).map((item) => {
      const volume = item.volumeId ? byId.get(String(item.volumeId)) : undefined;
      return {
        id: String(item._id),
        kind: item.kind,
        status: item.status,
        service: item.service,
        volume: volume ? toSummary(volume) : undefined,
        proposed: item.proposed,
        note: item.note,
        createdAt: item.createdAt?.toISOString(),
        rejectReason: item.rejectReason
      };
    }),
    page,
    hasMore: items.length > PAGE_SIZE
  });
});

const TERMS = ['free', 'subscription', 'library', 'purchase'];
const optionalCount = (value: unknown, field: string) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
    throw new HttpError(422, `${field} is invalid`);
  return value;
};

// A listing came from a source adapter; check it before it becomes a reader-facing link.
const validListing = (raw: unknown): Listing => {
  const listing = raw as Partial<Listing> | undefined;
  if (!listing || typeof listing.service !== 'string' || !isServiceSlug(listing.service)) {
    throw new HttpError(422, 'This item has no listing to apply');
  }
  let protocol = '';
  try {
    protocol = new URL(String(listing.url)).protocol;
  } catch {
    // reported below
  }
  if (protocol !== 'http:' && protocol !== 'https:') throw new HttpError(422, 'The listing URL is invalid');
  if (
    listing.terms !== undefined &&
    (!Array.isArray(listing.terms) || !listing.terms.every((t) => TERMS.includes(t)))
  ) {
    throw new HttpError(422, 'The listing terms are invalid');
  }
  return {
    service: listing.service,
    url: String(listing.url),
    nativeId: typeof listing.nativeId === 'string' ? listing.nativeId : undefined,
    terms: listing.terms,
    issuesAvailable: optionalCount(listing.issuesAvailable, 'issuesAvailable'),
    issuesTotal: optionalCount(listing.issuesTotal, 'issuesTotal')
  };
};

// A listing that matched no series creates one from what the source said about it.
const createVolumeFor = async (item: ReviewItemRecord) => {
  const proposed = item.proposed as {
    listing?: { title?: string; startYear?: number; publisher?: string };
    foundTitle?: string;
  };
  const parsed = parseVolumeName(proposed.listing?.title ?? proposed.foundTitle ?? '');
  const startYear = proposed.listing?.startYear ?? parsed.startYear;
  if (!toTitleKey(parsed.title)) throw new HttpError(422, 'The listing has no title to create a series from');
  const created = await volumeModel.create({
    title: parsed.title,
    titleKey: toTitleKey(parsed.title),
    slug: toSlug(parsed.title, startYear),
    ...(startYear ? { startYear } : {}),
    ...(parsed.endYear ? { endYear: parsed.endYear } : {}),
    ...(proposed.listing?.publisher ? { publisher: proposed.listing.publisher } : {}),
    searchText: searchWords([parsed.title, proposed.listing?.publisher].filter(Boolean).join(' ')).join(' '),
    availability: {}
  });
  return created.toObject() as VolumeRecord;
};

const applyMatch = async (item: ReviewItemRecord) => {
  const listing = validListing(item.proposed.listing);
  const volume = item.volumeId
    ? await volumeModel.findById(item.volumeId).lean<VolumeRecord>()
    : await createVolumeFor(item);
  if (!volume) throw new HttpError(404, 'The series for this item no longer exists');
  const entry = entryWhenFound(volume.availability?.[listing.service], listing, new Date(), 'review');
  await volumeModel.updateOne(
    { _id: volume._id },
    { $set: { [`availability.${listing.service}`]: entry } },
    { runValidators: true }
  );
};

// Runs a decision's side effect; if it fails, the item goes back to the queue and the original
// error reaches the admin. A failed put-back is logged, since the item then leaves the queue.
const decide = async (item: ReviewItemRecord, effect: () => Promise<unknown>) => {
  try {
    await effect();
  } catch (err) {
    await unclaim(item._id).catch((unclaimErr) =>
      logError(
        { err: unclaimErr, itemId: String(item._id) },
        'putting a review item back failed; it left the queue unapplied'
      )
    );
    throw err;
  }
};

reviewRouter.post('/:id/accept', async (req: Request<{ id: string }>, res: Response) => {
  const item = await claim(req.params.id, { status: 'accepted', reviewedBy: (res.locals.auth as AuthClaims).sub });
  await decide(item, async () => {
    if (item.kind === 'new_match') await applyMatch(item);
    else if (item.kind === 'identity') throw new HttpError(422, "Identity items can't be applied yet");
  });
  res.json({ msg: 'Accepted' });
});

reviewRouter.post('/:id/reject', async (req: Request<{ id: string }>, res: Response) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
  if (!reason) throw new HttpError(400, 'Say why it was rejected');
  const item = await claim(req.params.id, {
    status: 'rejected',
    reviewedBy: (res.locals.auth as AuthClaims).sub,
    rejectReason: reason
  });

  // A rejected match is a wrong-match failure: it joins the failure log with the original check's page.
  await decide(item, async () => {
    if (item.kind !== 'new_match' || !item.service) return;
    const original = item.checkId ? await checkModel.findById(item.checkId).lean<CheckRecord>() : null;
    await checkModel.create({
      service: item.service,
      volumeId: item.volumeId,
      url: original?.url,
      step: 'match',
      outcome: 'failed',
      failureType: 'wrong_match',
      signature: `${item.service}:match:wrong_match`,
      message: reason,
      codeVersion: original?.codeVersion,
      artifacts: original?.artifacts
    });
  });
  res.json({ msg: 'Rejected' });
});
