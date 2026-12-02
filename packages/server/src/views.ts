import { getService, isServiceSlug, ServiceSlug, VolumeSummary, VolumeView } from '@justreadcomics/common/dist/catalog';
import { VolumeRecord } from '@justreadcomics/shared-node/dist/model/catalog';
import { imageUrl } from '@justreadcomics/shared-node/dist/s3/s3';

// API shapes for readers: only `listed` availability, dates as ISO strings, covers as full URLs.

const listedServices = (volume: VolumeRecord) =>
  (
    Object.entries(volume.availability ?? {}) as [ServiceSlug, NonNullable<VolumeRecord['availability'][ServiceSlug]>][]
  ).filter(([slug, entry]) => entry?.status === 'listed' && isServiceSlug(slug));

export const toSummary = (volume: VolumeRecord): VolumeSummary => ({
  id: String(volume._id),
  title: volume.title,
  slug: volume.slug,
  startYear: volume.startYear,
  endYear: volume.endYear,
  publisher: volume.publisher,
  coverUrl: imageUrl(volume.coverKey),
  services: listedServices(volume).map(([slug]) => slug)
});

export const toView = (volume: VolumeRecord, otherVolumes: VolumeRecord[]): VolumeView => ({
  ...toSummary(volume),
  description: volume.description,
  credits: volume.credits,
  publisherPage: volume.publisherPage,
  availability: listedServices(volume).map(([slug, entry]) => ({
    service: getService(slug),
    terms: entry.terms,
    coverage: entry.coverage,
    issuesAvailable: entry.issuesAvailable,
    issuesTotal: entry.issuesTotal,
    url: entry.url,
    lastCheckedAt: entry.lastCheckedAt?.toISOString()
  })),
  otherVolumes: otherVolumes.map(toSummary)
});
