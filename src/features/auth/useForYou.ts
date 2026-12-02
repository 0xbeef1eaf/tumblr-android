import { getForYou } from '@/api/endpoints/user';
import type { ForYouPage } from '@/api/schemas/user';
import { normalizePosts } from '@/domain/galleryItem';
import { MINUTE } from '@/lib/queryClient';
import { useGalleryMinItems, useGalleryPaging, type GalleryItem } from '@/features/gallery';

import { useAuthStore } from './authStore';
import type { GalleryFeed } from './feed';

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

/**
 * Tumblr's algorithmic "For You" feed (`/v2/tabs/for_you`, undocumented; see API.md),
 * paged by the opaque cursor from `_links.next`.
 */
export interface UseForYouOptions {
  /** Narrows the visible items (e.g. "hide posts you've seen"); paging counts only these. */
  filterItems?: (items: GalleryItem[]) => GalleryItem[];
}

export function useForYou({ filterItems }: UseForYouOptions = {}): GalleryFeed {
  const signedIn = useAuthStore((s) => s.status === 'signedIn');
  const minItems = useGalleryMinItems();
  return useGalleryPaging<ForYouPage, string>({
    queryKey: ['forYou'],
    fetchPage: (cursor, signal) => getForYou({ cursor, limit: PAGE_SIZE, signal }),
    getItems: (page) => normalizePosts(page.posts),
    getNextCursor: forYouNextCursor,
    enabled: signedIn,
    minItems,
    filterItems,
    // Never refetch the loaded pages behind the user's back (stale cursors mix old and new
    // posts): the screen starts over itself once the feed is old (FOR_YOU_RESET_AFTER).
    staleTime: Infinity,
  });
}
