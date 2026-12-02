import type { Page, VolumeSummary, VolumeView } from '@justreadcomics/common/dist/catalog';

import { api } from './api';

export interface VolumeFields {
  title: string;
  startYear?: number | string;
  endYear?: number | string;
  publisher?: string;
  description?: string;
  credits?: { name: string; role: string }[];
}

export const searchVolumes = (q: string, page = 0) =>
  api<Page<VolumeSummary>>(`/volumes?${new URLSearchParams({ q, page: String(page) })}`);

export const getFeaturedVolumes = () => api<Page<VolumeSummary>>('/volumes/featured');

export const getVolume = (id: string) => api<VolumeView>(`/volumes/${encodeURIComponent(id)}`);

export const reportProblem = (id: string, message: string) =>
  api<{ msg: string }>(`/volumes/${encodeURIComponent(id)}/report`, {
    method: 'POST',
    body: JSON.stringify({ message })
  });

export const createVolume = (fields: VolumeFields) =>
  api<VolumeView>('/volumes', { method: 'POST', body: JSON.stringify(fields), admin: true });

export const updateVolume = (id: string, fields: Partial<VolumeFields>) =>
  api<VolumeView>(`/volumes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(fields), admin: true });

export const uploadCover = (id: string, file: File) => {
  const body = new FormData();
  body.append('cover', file);
  return api<VolumeView>(`/volumes/${encodeURIComponent(id)}/cover`, { method: 'PUT', body, admin: true });
};

export const requestCheck = (id: string) =>
  api<{ msg: string }>(`/volumes/${encodeURIComponent(id)}/check`, { method: 'POST', admin: true });
