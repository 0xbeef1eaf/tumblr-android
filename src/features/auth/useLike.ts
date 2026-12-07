import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { useCallback, useMemo } from 'react';

import { like, unlike } from '@/api/endpoints/user';
import type { GalleryItem } from '@/domain/galleryItem';
import { toast } from '@/ui/primitives/toastStore';

import { useAuthStore } from './authStore';
import { useBookmarksStore } from './bookmarksStore';
import { useInteractionStore } from './interactionStore';
import { likesQueryKey } from './queryKeys';

export interface LikeState {
  liked: boolean;
  toggle: () => void;
  isPending: boolean;
}

interface LikeVariables {
  item: GalleryItem;
  /** The state to move to. */
  target: boolean;
}

interface LikeContext {
  signedIn: boolean;
  /** `interactionStore` optimistic overrides keyed by post id. */
  overrides: Readonly<Record<string, boolean>>;
  bookmarks: readonly Pick<GalleryItem, 'id'>[];
}

/** Signed in: optimistic override, else the server's `liked`. Guest: on-device bookmark. */
export function resolveLiked(item: GalleryItem, ctx: LikeContext): boolean {
  if (!ctx.signedIn) return ctx.bookmarks.some((b) => b.id === item.id);
  return ctx.overrides[item.postId] ?? item.liked ?? false;
}

function currentLikeContext(): LikeContext {
  return {
    signedIn: useAuthStore.getState().status === 'signedIn',
    overrides: useInteractionStore.getState().likes,
    bookmarks: useBookmarksStore.getState().items,
  };
}

/**
 * `(item) => liked` for lists that cannot call `useLike` per item (e.g. the gallery's
 * long-press sheet); re-renders when likes, overrides or bookmarks change.
 */
export function useIsLiked(): (item: GalleryItem) => boolean {
  const signedIn = useAuthStore((s) => s.status === 'signedIn');
  const overrides = useInteractionStore((s) => s.likes);
  const bookmarks = useBookmarksStore((s) => s.items);
  return useMemo(() => {
    const ctx = { signedIn, overrides, bookmarks };
    return (item: GalleryItem) => resolveLiked(item, ctx);
  }, [signedIn, overrides, bookmarks]);
}

function tick(): void {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
}

/** Optimistic like/unlike: rolls back with a toast on failure, then refreshes the active profile's likes. */
function useLikeMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ item, target }: LikeVariables) => {
      const params = { id: item.postId, reblog_key: item.reblogKey };
      return target ? like(params) : unlike(params);
    },
    onMutate: ({ item, target }) => {
      const profileId = useAuthStore.getState().activeProfileId;
      useInteractionStore.getState().setLike(item.postId, target);
      return { profileId };
    },
    onError: (_error, { item, target }, context) => {
      if (context?.profileId && useAuthStore.getState().activeProfileId === context.profileId) {
        useInteractionStore.getState().setLike(item.postId, !target);
        toast.error(target ? "Couldn't like this post" : "Couldn't remove the like");
      }
    },
    onSettled: (_data, _error, _vars, context) => {
      const key = context?.profileId ? likesQueryKey(context.profileId) : ['likes'];
      return queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

function toggleBookmark(item: GalleryItem): void {
  const saved = useBookmarksStore.getState().toggle(item);
  toast.show(saved ? 'Saved to Likes on this device' : 'Removed from Likes');
}

/**
 * Like state of one item. Signed in: optimistic toggle shared through `interactionStore`
 * (so every tile of the post updates). Guest: toggles a local bookmark instead.
 */
export function useLike(item: GalleryItem): LikeState {
  const signedIn = useAuthStore((s) => s.status === 'signedIn');
  const override = useInteractionStore((s) => s.likes[item.postId]);
  const bookmarked = useBookmarksStore((s) => s.items.some((b) => b.id === item.id));
  const { mutate, isPending } = useLikeMutation();

  const liked = signedIn ? (override ?? item.liked ?? false) : bookmarked;

  const toggle = useCallback(() => {
    tick();
    if (!signedIn) return toggleBookmark(item);
    if (isPending) return;
    mutate({ item, target: !liked });
  }, [signedIn, item, isPending, mutate, liked]);

  return { liked, toggle, isPending };
}

/**
 * Imperative variant for lists (`MasonryGallery`'s `onLike`): toggles whichever item it is
 * given, reading the current state at call time.
 */
export function useToggleLike(): (item: GalleryItem) => void {
  const { mutate } = useLikeMutation();
  return useCallback(
    (item: GalleryItem) => {
      tick();
      const ctx = currentLikeContext();
      if (!ctx.signedIn) return toggleBookmark(item);
      mutate({ item, target: !resolveLiked(item, ctx) });
    },
    [mutate],
  );
}

/**
 * Like-only variant for the viewer's double tap: likes the item if it is not liked yet and
 * never unlikes (no-op when already liked). Guests get a local bookmark, as with `useLike`.
 * Haptics are left to the caller (the viewer ticks on every double tap).
 */
export function useEnsureLiked(): (item: GalleryItem) => void {
  const { mutate } = useLikeMutation();
  return useCallback(
    (item: GalleryItem) => {
      const ctx = currentLikeContext();
      if (resolveLiked(item, ctx)) return;
      if (!ctx.signedIn) return toggleBookmark(item);
      mutate({ item, target: true });
    },
    [mutate],
  );
}
