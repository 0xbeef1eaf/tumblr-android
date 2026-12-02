import type { GalleryItem } from '@/domain/galleryItem';

/** What `MasonryGallery` needs from a paged source (structurally `useGalleryPaging`'s result). */
export interface GalleryFeed {
  items: GalleryItem[];
  isLoading: boolean;
  isFetchingNextPage: boolean;
  hasNextPage: boolean;
  fetchNextPage: () => unknown;
  refetch: () => unknown;
  /** Pull-to-refresh: start over from the first page. */
  refresh: () => unknown;
  /** Full refresh: drop every loaded page and start over (optional for simple feeds). */
  reset?: () => unknown;
  /** When page one was last fetched; `undefined` while nothing is loaded. */
  refreshedAt?: number;
  isRefetching: boolean;
  error: unknown;
}
