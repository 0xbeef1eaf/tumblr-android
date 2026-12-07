import { getDashboard } from '@/api/endpoints/user';
import type { DashboardResponse } from '@/api/schemas/user';
import { normalizePosts } from '@/domain/galleryItem';
import { useGalleryMinItems, useGalleryPaging, type GalleryItem } from '@/features/gallery';

import { useAuthStore } from './authStore';
import type { GalleryFeed } from './feed';
import { dashboardQueryKey } from './queryKeys';

/** `/user/dashboard` caps `limit` at 20 (API.md). */
const PAGE_SIZE = 20;

/**
 * Tumblr stops answering `/user/dashboard` past roughly this `offset` (pages come back
 * empty), which is why the feed used to stop after ~250 posts. From here on we page by
 * `before_id` (the oldest post seen) instead.
 */
export const DASHBOARD_OFFSET_CAP = 250;

/** Params we always send ourselves; ignored when they come back in `_links.next`. */
const OWN_PARAMS = new Set(['npf', 'reblog_info', 'limit', 'api_key']);

/**
 * Next-page query, serialised as a URL query string so it works as a page cursor:
 * 1. `_links.next.query_params` when Tumblr sends them (whatever it pages by);
 * 2. otherwise `offset` = posts seen so far;
 * 3. once that offset would pass the cap, `before_id` = the oldest post id seen.
 * `undefined` (stop) after an empty page.
 */
export function dashboardNextCursor(
  page: DashboardResponse,
  allPages: DashboardResponse[],
): string | undefined {
  if (page.posts.length === 0) return undefined;

  const seen = allPages.reduce((count, p) => count + p.posts.length, 0);
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(page._links?.next?.query_params ?? {})) {
    if (!OWN_PARAMS.has(key) && String(value) !== '') params[key] = String(value);
  }
  if (Object.keys(params).length === 0) params.offset = String(seen);

  // An opaque Tumblr cursor (anything but a bare offset) is trusted as is. Past the cap stay
  // on `before_id`, even if `_links.next` offers an offset again.
  const offsetOnly = Object.keys(params).every((key) => key === 'offset');
  const offset = Math.max(seen, Number(params.offset ?? 0));
  if (offsetOnly && offset >= DASHBOARD_OFFSET_CAP) {
    const oldest = oldestPostId(allPages);
    if (oldest === undefined) return undefined;
    return new URLSearchParams({ before_id: oldest }).toString();
  }
  return new URLSearchParams(params).toString();
}

/** Smallest post id seen (ids grow over time); ids are compared as BigInt-safe strings. */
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

/** Media from followed blogs. */
export function useDashboard({ filterItems }: UseDashboardOptions = {}): GalleryFeed {
  const signedIn = useAuthStore((s) => s.status === 'signedIn');
  const activeProfileId = useAuthStore((s) => s.activeProfileId);
  const profileId = activeProfileId ?? '';
  const minItems = useGalleryMinItems();
  return useGalleryPaging<DashboardResponse, string>({
    queryKey: dashboardQueryKey(profileId),
    fetchPage: (cursor, signal) =>
      getDashboard({
        limit: PAGE_SIZE,
        signal,
        ...Object.fromEntries(new URLSearchParams(cursor ?? '')),
      }),
    getItems: (page) => normalizePosts(page.posts),
    getNextCursor: dashboardNextCursor,
    enabled: signedIn && profileId.length > 0,
    minItems,
    filterItems,
  });
}
