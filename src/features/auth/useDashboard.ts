import { getDashboard } from '@/api/endpoints/user';
import type { DashboardResponse } from '@/api/schemas/user';
import { normalizePosts } from '@/domain/galleryItem';
import { useGalleryMinItems, useGalleryPaging, type GalleryItem } from '@/features/gallery';

import { useAuthStore } from './authStore';
import type { GalleryFeed } from './feed';

/** `/user/dashboard` caps `limit` at 20 (API.md). */
const PAGE_SIZE = 20;

/**
 * In practice `/user/dashboard` stops returning posts past roughly this `offset` (the feed
 * used to end after ~250 posts), although Tumblr's docs list no cap. Past it we page by post
 * id instead; see `dashboardNextCursor`.
 */
export const DASHBOARD_OFFSET_CAP = 250;

/** Params we always send ourselves; ignored when they come back in `_links.next`. */
const OWN_PARAMS = new Set(['npf', 'reblog_info', 'limit', 'api_key']);

/**
 * Id-based paging past the offset cap, in the order we try them:
 * - `since_id`: the documented way to page the dashboard ("get a set of posts, and then get
 *   posts since the last ID of the previous set").
 * - `before_id`: documented for drafts; tried only if `since_id` brings back nothing older
 *   (e.g. it returns posts newer than the id, i.e. the top of the dashboard again).
 */
export const DASHBOARD_ID_PARAMS = ['since_id', 'before_id'] as const;
type IdParam = (typeof DASHBOARD_ID_PARAMS)[number];

function idCursor(param: IdParam, id: string): string {
  return new URLSearchParams({ [param]: id }).toString();
}

/**
 * Next-page query, serialised as a URL query string so it works as a page cursor:
 * 1. `_links.next.query_params` when Tumblr sends them (whatever it pages by);
 * 2. otherwise `offset` = posts seen so far;
 * 3. once that offset reaches the cap, `since_id` = the oldest post id seen, then on with
 *    whichever id param last brought older posts (see `DASHBOARD_ID_PARAMS`).
 * `undefined` (stop) after an empty page, or when no id param brings anything older.
 */
export function dashboardNextCursor(
  page: DashboardResponse,
  allPages: DashboardResponse[],
  lastCursor?: string,
): string | undefined {
  const oldest = oldestPostId(allPages);

  // Already paging by id: keep the param while it reaches further back, else try the next.
  // An empty page counts as not reaching further, so it falls through to the next param.
  const last = new URLSearchParams(lastCursor ?? '');
  const lastParam = DASHBOARD_ID_PARAMS.find((param) => last.get(param) !== null);
  if (lastParam !== undefined) {
    if (oldest === undefined) return undefined;
    const before = oldestPostId(allPages.slice(0, -1));
    const reachedFurther =
      page.posts.length > 0 && (before === undefined || compareIds(oldest, before) < 0);
    if (reachedFurther) return idCursor(lastParam, oldest);
    const next = DASHBOARD_ID_PARAMS[DASHBOARD_ID_PARAMS.indexOf(lastParam) + 1];
    return next === undefined ? undefined : idCursor(next, oldest);
  }

  if (page.posts.length === 0) return undefined;
  const seen = allPages.reduce((count, p) => count + p.posts.length, 0);
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(page._links?.next?.query_params ?? {})) {
    if (!OWN_PARAMS.has(key) && String(value) !== '') params[key] = String(value);
  }
  if (Object.keys(params).length === 0) params.offset = String(seen);

  // An opaque Tumblr cursor (anything but a bare offset) is trusted as is.
  const offsetOnly = Object.keys(params).every((key) => key === 'offset');
  const offset = Math.max(seen, Number(params.offset ?? 0));
  if (offsetOnly && offset >= DASHBOARD_OFFSET_CAP) {
    return oldest === undefined ? undefined : idCursor('since_id', oldest);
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
  const minItems = useGalleryMinItems();
  return useGalleryPaging<DashboardResponse, string>({
    queryKey: ['dashboard'],
    fetchPage: (cursor, signal) =>
      getDashboard({
        limit: PAGE_SIZE,
        signal,
        ...Object.fromEntries(new URLSearchParams(cursor ?? '')),
      }),
    getItems: (page) => normalizePosts(page.posts),
    getNextCursor: dashboardNextCursor,
    enabled: signedIn,
    minItems,
    filterItems,
  });
}
