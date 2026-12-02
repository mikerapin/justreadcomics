import type { Page, ReviewItemView } from '@justreadcomics/common/dist/catalog';

import { api } from './api';

export const listReviewItems = (status: 'pending' | 'accepted' | 'rejected' = 'pending', page = 0) =>
  api<Page<ReviewItemView>>(`/review?${new URLSearchParams({ status, page: String(page) })}`, { admin: true });

export const acceptReviewItem = (id: string) =>
  api<{ msg: string }>(`/review/${id}/accept`, { method: 'POST', admin: true });

export const rejectReviewItem = (id: string, reason: string) =>
  api<{ msg: string }>(`/review/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }), admin: true });
