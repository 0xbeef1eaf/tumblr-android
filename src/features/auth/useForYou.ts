import { useQueryClient, type QueryClient } from '@tanstack/react-query';

import { getForYou } from '@/api/endpoints/user';
import { isApiError } from '@/api/errors';
import type { Post } from '@/api/schemas/post';
import type { ForYouPage } from '@/api/schemas/user';
import { normalizePosts } from '@/domain/galleryItem';
import { interleave } from '@/domain/recommend';
import { MINUTE } from '@/lib/queryClient';
import { useGalleryMinItems, useGalleryPaging, type GalleryItem } from '@/features/gallery';
import { useSetting } from '@/features/settings/settingsStore';

import { useAuthStore } from './authStore';
import type { GalleryFeed } from './feed';
import { takeLocalPicks, type LocalCursor, type LocalPicksUser } from './localPicks';
import { forYouQueryKey } from './queryKeys';

/** Coming back to For You after this long drops the old posts and loads fresh ones. */
export const FOR_YOU_RESET_AFTER = 15 * MINUTE;

/** The endpoint takes `limit`; if Tumblr caps it lower, pages are just shorter. */
const PAGE_SIZE = 40;

/**
 * A page whose elements are all non-post objects (blog carousels, ads) can still carry a
 * cursor: paging stops only when there is no cursor or the page had no elements at all.
 */
export function forYouNextCursor(page: ForYouPage): string | undefined {
  return page.elementCount === 0 ? undefined : page.nextCursor;
}

/** The endpoint is undocumented: Tumblr may refuse it to third-party apps (403/404). */
export function isForYouUnavailable(error: unknown): boolean {
  return isApiError(error) && (error.status === 403 || error.status === 404);
}

/**
 * Where each source continues. `tumblr`: `undefined` = first page, a string = Tumblr's
 * cursor, `null` = done (or refused). `local`: `null` = no local picks (off or used up).
 */
export interface ForYouCursor {
  tumblr?: string | null;
  local: LocalCursor | null;
}

/** One cached For You page: both sources' posts, mixed, plus where each continues. */
export interface MixedForYouPage {
  posts: Post[];
  next: ForYouCursor;
  /** Tumblr answered 403/404, so this page and the rest are local picks only. */
  tumblrUnavailable?: boolean;
}

export function firstForYouCursor(localPicks: boolean): ForYouCursor {
  return { tumblr: undefined, local: localPicks ? { round: 0, offset: 0 } : null };
}

/** Page cursors are strings so `useGalleryPaging` can spot one it already requested. */
export const encodeForYouCursor = (cursor: ForYouCursor): string => JSON.stringify(cursor);

export function decodeForYouCursor(raw: string | undefined, localPicks: boolean): ForYouCursor {
  if (raw === undefined) return firstForYouCursor(localPicks);
  try {
    const parsed = JSON.parse(raw) as Partial<ForYouCursor>;
    return { tumblr: parsed.tumblr, local: parsed.local ?? null };
  } catch {
    return firstForYouCursor(localPicks);
  }
}

/** `undefined` once neither source has anything left. */
export function mixedNextCursor(page: MixedForYouPage): string | undefined {
  const { tumblr, local } = page.next;
  if (tumblr === null && local === null) return undefined;
  return encodeForYouCursor(page.next);
}

export interface FetchForYouDeps {
  client: QueryClient;
  /** Signed-in user; local picks are skipped without one. */
  user: LocalPicksUser | null;
  signal?: AbortSignal;
}

/**
 * One For You page: Tumblr's next page and the next `LOCAL_PER_PAGE` local picks, fetched
 * together and spread evenly through each other (`interleave`).
 * - With local picks on, a 403/404 from Tumblr ends its side quietly and the feed carries on
 *   with local picks alone; with them off the error surfaces (the "not offered" state).
 * - A failed local side adds nothing and keeps its cursor, so the next page tries again
 *   (`useGalleryPaging` stops if the cursor repeats).
 */
export async function fetchForYouPage(
  cursor: ForYouCursor,
  { client, user, signal }: FetchForYouDeps,
): Promise<MixedForYouPage> {
  const localCursor = user ? cursor.local : null;
  const tumblrTask =
    cursor.tumblr === null ? null : getForYou({ cursor: cursor.tumblr, limit: PAGE_SIZE, signal });
  const localTask =
    localCursor && user
      ? takeLocalPicks(client, user, localCursor).catch(() => ({
          posts: [] as Post[],
          next: localCursor,
        }))
      : null;

  let tumblrPage: ForYouPage | undefined;
  let tumblrUnavailable = false;
  try {
    tumblrPage = tumblrTask ? await tumblrTask : undefined;
  } catch (error) {
    if (!(localTask && isForYouUnavailable(error))) throw error;
    tumblrUnavailable = true;
  }
  const local = localTask ? await localTask : null;

  return {
    posts: interleave(tumblrPage?.posts ?? [], local?.posts ?? []),
    next: {
      tumblr: tumblrPage ? (forYouNextCursor(tumblrPage) ?? null) : null,
      local: local ? local.next : null,
    },
    ...(tumblrUnavailable ? { tumblrUnavailable } : {}),
  };
}

/**
 * Tumblr's algorithmic "For You" feed (`/v2/tabs/for_you`, undocumented; see API.md),
 * paged by the opaque cursor from `_links.next`, with the local picks (`localPicks.ts`,
 * Settings → Local picks in For You) mixed into every page.
 */
export interface UseForYouOptions {
  /** Narrows the visible items (e.g. "hide posts you've seen"); paging counts only these. */
  filterItems?: (items: GalleryItem[]) => GalleryItem[];
}

export function useForYou({ filterItems }: UseForYouOptions = {}): GalleryFeed {
  const client = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const activeProfileId = useAuthStore((s) => s.activeProfileId);
  const signedIn = useAuthStore((s) => s.status === 'signedIn');
  const localPicks = useSetting('forYouLocalPicks');
  const likesHistory = useSetting('forYouLikesHistory');
  const minItems = useGalleryMinItems();
  const profileId = activeProfileId ?? '';
  const picksUser = signedIn && user ? { ...user, profileId, likesHistory } : null;
  return useGalleryPaging<MixedForYouPage, string>({
    // The setting is part of the key: switching it starts a feed of the other kind.
    queryKey: forYouQueryKey(profileId, localPicks, likesHistory),
    fetchPage: (raw, signal) =>
      fetchForYouPage(decodeForYouCursor(raw, localPicks), { client, user: picksUser, signal }),
    getItems: (page) => normalizePosts(page.posts),
    getNextCursor: mixedNextCursor,
    enabled: signedIn && profileId.length > 0,
    minItems,
    filterItems,
    // Never refetch the loaded pages behind the user's back (stale cursors mix old and new
    // posts): the screen starts over itself once the feed is old (FOR_YOU_RESET_AFTER).
    staleTime: Infinity,
  });
}
