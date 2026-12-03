import { parseVolumeName, searchWords, toSlug, toTitleKey } from '@justreadcomics/common/dist/catalog';
import { volumeModel, VolumeRecord } from '../model/catalog';

/**
 * Creates a volume from what a service lists: a title that may carry its years ("Avengers (2018 -
 * 2023)"), an optional start year that wins over the parsed one, and an optional publisher.
 * Returns undefined when the title has no letter or digit to key it by.
 */
export const createVolumeFromListing = async (listing: {
  title: string;
  startYear?: number;
  endYear?: number;
  publisher?: string;
}) => {
  const parsed = parseVolumeName(listing.title);
  const startYear = listing.startYear ?? parsed.startYear;
  const endYear = listing.endYear ?? parsed.endYear;
  const titleKey = toTitleKey(parsed.title);
  if (!titleKey) return undefined;
  const created = await volumeModel.create({
    title: parsed.title,
    titleKey,
    slug: toSlug(parsed.title, startYear),
    ...(startYear ? { startYear } : {}),
    ...(endYear ? { endYear } : {}),
    ...(listing.publisher ? { publisher: listing.publisher } : {}),
    searchText: searchWords([parsed.title, listing.publisher].filter(Boolean).join(' ')).join(' '),
    availability: {}
  });
  return created.toObject() as VolumeRecord;
};
