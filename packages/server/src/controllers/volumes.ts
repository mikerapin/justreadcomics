import express, { Request, Response } from 'express';
import { isValidObjectId, Types } from 'mongoose';
import { Page, searchWords, toSlug, toTitleKey, VolumeSummary } from '@justreadcomics/common/dist/catalog';
import { reviewItemModel, volumeModel, VolumeRecord } from '@justreadcomics/shared-node/dist/model/catalog';
import { adminOnly } from '@justreadcomics/shared-node/dist/middleware/auth';
import { uploadCover } from '@justreadcomics/shared-node/dist/s3/s3';
import { imageUpload } from '@justreadcomics/shared-node/dist/util/multer';
import { HttpError } from '../http-error';
import { toSummary, toView } from '../views';

export const volumesRouter = express.Router();

const PAGE_SIZE = 24;

const findVolume = async (id: string) => {
  const volume = isValidObjectId(id) ? await volumeModel.findById(id).lean<VolumeRecord>() : null;
  if (!volume) throw new HttpError(404, 'No such series');
  return volume;
};

const optionalYear = (value: unknown, field: string) => {
  if (value === undefined || value === null || value === '') return undefined;
  const year = Number(value);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) throw new HttpError(400, `${field} must be a year`);
  return year;
};
const optionalText = (value: unknown, field: string, max: number) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > max)
    throw new HttpError(400, `${field} must be text up to ${max} characters`);
  return value.trim() || undefined;
};

// Fields an admin can edit, plus everything derived from them.
const editableFields = (body: Record<string, unknown>, current?: VolumeRecord) => {
  const title = 'title' in body || !current ? optionalText(body.title, 'title', 300) : current.title;
  if (!title) throw new HttpError(400, 'title is required');
  // Keys and search text keep only Latin letters and digits, so a title needs at least one.
  if (!toTitleKey(title)) throw new HttpError(400, 'title needs at least one letter or digit');
  const startYear = 'startYear' in body ? optionalYear(body.startYear, 'startYear') : current?.startYear;
  const endYear = 'endYear' in body ? optionalYear(body.endYear, 'endYear') : current?.endYear;
  const publisher = 'publisher' in body ? optionalText(body.publisher, 'publisher', 100) : current?.publisher;
  const description =
    'description' in body ? optionalText(body.description, 'description', 5000) : current?.description;
  let credits = current?.credits;
  if ('credits' in body) {
    if (!Array.isArray(body.credits)) throw new HttpError(400, 'credits must be a list');
    credits = body.credits.map((c: { name?: unknown; role?: unknown }) => ({
      name: optionalText(c?.name, 'credit name', 200) ?? '',
      role: optionalText(c?.role, 'credit role', 100) ?? ''
    }));
    credits = credits.filter((c) => c.name);
  }
  return {
    title,
    titleKey: toTitleKey(title),
    slug: toSlug(title, startYear),
    startYear,
    endYear,
    publisher,
    description,
    credits,
    searchText: searchWords([title, current?.legacyName, publisher].filter(Boolean).join(' ')).join(' ')
  };
};

// Unset optional fields an admin cleared, instead of storing undefined.
const toUpdate = (fields: Record<string, unknown>) => {
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, ''> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) $unset[key] = '';
    else $set[key] = value;
  }
  return { $set, $unset };
};

volumesRouter.get('/', async (req: Request, res: Response<Page<VolumeSummary>>) => {
  const page = Math.max(0, Math.min(Number(req.query.page) || 0, 1000));
  const q = String(req.query.q ?? '');
  const words = searchWords(q).slice(0, 8);
  const key = toTitleKey(q);
  // A query with nothing searchable (punctuation, non-Latin script) matches nothing, not everything.
  if (q.trim() && !words.length) {
    res.json({ data: [], page, hasMore: false });
    return;
  }
  // Rank: the exact title, then titles that start with the query, then everything else matching.
  const rank = key
    ? { $cond: [{ $eq: ['$titleKey', key] }, 0, { $cond: [{ $eq: [{ $indexOfCP: ['$titleKey', key] }, 0] }, 1, 2] }] }
    : 0;
  const found = await volumeModel.aggregate<VolumeRecord>([
    { $match: words.length ? { searchText: { $all: words.map((w) => new RegExp(`\\b${w}`)) } } : {} },
    { $addFields: { _rank: rank } },
    { $sort: { _rank: 1, titleKey: 1, startYear: 1, _id: 1 } },
    { $skip: page * PAGE_SIZE },
    { $limit: PAGE_SIZE + 1 }
  ]);
  res.json({ data: found.slice(0, PAGE_SIZE).map(toSummary), page, hasMore: found.length > PAGE_SIZE });
});

volumesRouter.get('/featured', async (req: Request, res: Response<Page<VolumeSummary>>) => {
  const sample = await volumeModel.aggregate<VolumeRecord>([
    { $match: { coverKey: { $exists: true } } },
    { $sample: { size: 3 } }
  ]);
  res.json({ data: sample.map(toSummary), page: 0, hasMore: false });
});

volumesRouter.get('/:id', async (req: Request<{ id: string }>, res: Response) => {
  const volume = await findVolume(req.params.id);
  const others = await volumeModel
    .find({ titleKey: volume.titleKey, _id: { $ne: volume._id } })
    .sort({ startYear: 1 })
    .limit(20)
    .lean<VolumeRecord[]>();
  res.json(toView(volume, others));
});

// Readers flag a wrong or missing listing; it lands in the review queue, not in the data.
volumesRouter.post('/:id/report', async (req: Request<{ id: string }>, res: Response) => {
  const volume = await findVolume(req.params.id);
  const message = optionalText(req.body?.message, 'message', 1000);
  if (!message) throw new HttpError(400, 'message is required');
  await reviewItemModel.create({ kind: 'user_report', volumeId: volume._id, proposed: { message } });
  res.status(201).json({ msg: 'Thanks, we will take a look' });
});

volumesRouter.post('/', adminOnly, async (req: Request, res: Response) => {
  const fields = editableFields(req.body ?? {});
  const created = await volumeModel.create({ _id: new Types.ObjectId(), ...toUpdate(fields).$set, availability: {} });
  res.status(201).json(toView(created.toObject(), []));
});

volumesRouter.patch('/:id', adminOnly, async (req: Request<{ id: string }>, res: Response) => {
  const current = await findVolume(req.params.id);
  const updated = await volumeModel
    .findByIdAndUpdate(current._id, toUpdate(editableFields(req.body ?? {}, current)), {
      new: true,
      runValidators: true
    })
    .lean<VolumeRecord>();
  if (!updated) throw new HttpError(404, 'No such series');
  res.json(toView(updated, []));
});

volumesRouter.put(
  '/:id/cover',
  adminOnly,
  imageUpload.single('cover'),
  async (req: Request<{ id: string }>, res: Response) => {
    const volume = await findVolume(req.params.id);
    if (!req.file) throw new HttpError(400, 'Attach an image as "cover"');
    const coverKey = await uploadCover(volume.slug, req.file.buffer);
    const updated = await volumeModel
      .findByIdAndUpdate(volume._id, { $set: { coverKey } }, { new: true })
      .lean<VolumeRecord>();
    if (!updated) throw new HttpError(404, 'No such series');
    res.json(toView(updated, []));
  }
);

// The worker checks requested volumes on its next run.
volumesRouter.post('/:id/check', adminOnly, async (req: Request<{ id: string }>, res: Response) => {
  const volume = await findVolume(req.params.id);
  await volumeModel.updateOne({ _id: volume._id }, { $set: { checkRequestedAt: new Date() } });
  res.status(202).json({ msg: 'Queued for the next check run' });
});
