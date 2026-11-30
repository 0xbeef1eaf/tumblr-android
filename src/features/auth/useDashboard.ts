import { getDashboard } from '@/api/endpoints/user';
import type { DashboardResponse } from '@/api/schemas/user';
import { normalizePosts } from '@/domain/galleryItem';
import { useGalleryMinItems, useGalleryPaging, type GalleryItem } from '@/features/gallery';

import { useAuthStore } from './authStore';
import type { GalleryFeed } from './feed';

/** `/user/dashboard` caps `limit` at 20 (API.md). */
const PAGE_SIZE = 20;

/**
 * Next page = posts older than the oldest post loaded so far (`before_id`).
 *
 * Checked against the live API (2026-11-30): `offset` is clamped at 250 (any larger offset
 * returns the offset-250 page again, which is why the feed used to stall around 250 posts),
 * `since_id` returns posts newer than the id, and no `_links` come back. `before_id`
 * paged 800 posts deep with no gaps or repeats.
 *
 * `undefined` (stop) after an empty page. A page that brings nothing older repeats the
 * cursor, which `useGalleryPaging` treats as the end.
 */
export function dashboardNextCursor(
  page: DashboardResponse,
  allPages: DashboardResponse[],
): string | undefined {
  if (page.posts.length === 0) return undefined;
  return oldestPostId(allPages);
}

/** Smallest post id seen (ids grow over time), compared as strings to keep precision. */
function oldestPostId(pages: DashboardResponse[]): string | undefined {
  let oldest: string | undefined;
  for (const { posts } of pages) {
    for (const post of posts) {
      const id = post.id_string;
      if (!id || !/^\d+$/.test(id)) continue;
      if (oldest === undefined || compareIds(id, oldest) < 0) oldest = id;
    }
  }
  return oldest;
}

function compareIds(a: string, b: string): number {
  return a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0;
}

export interface UseDashboardOptions {
  /** Narrows the visible items (e.g. "hide posts you've seen"); paging counts only these. */
  filterItems?: (items: GalleryItem[]) => GalleryItem[];
}

/** Media from followed blogs, paged by `before_id` (see `dashboardNextCursor`). */
export function useDashboard({ filterItems }: UseDashboardOptions = {}): GalleryFeed {
  const signedIn = useAuthStore((s) => s.status === 'signedIn');
  const minItems = useGalleryMinItems();
  return useGalleryPaging<DashboardResponse, string>({
    queryKey: ['dashboard'],
    fetchPage: (cursor, signal) => getDashboard({ beforeId: cursor, limit: PAGE_SIZE, signal }),
    getItems: (page) => normalizePosts(page.posts),
    getNextCursor: dashboardNextCursor,
    enabled: signedIn,
    minItems,
    filterItems,
  });
}
