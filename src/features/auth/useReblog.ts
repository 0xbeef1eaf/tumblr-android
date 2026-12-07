import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { useCallback } from 'react';

import { getBlogInfo } from '@/api/endpoints/blog';
import { reblog as reblogRequest } from '@/api/endpoints/user';
import type { GalleryItem } from '@/domain/galleryItem';
import { toast } from '@/ui/primitives/toastStore';

import { useAuthStore } from './authStore';
import { dashboardQueryKey } from './queryKeys';
import { useUser } from './useUser';

export interface ReblogInput {
  item: GalleryItem;
  comment?: string;
  tags?: string[];
}

export interface ReblogState {
  /** Resolves `true` when the reblog succeeded. */
  reblog: (input: ReblogInput) => Promise<boolean>;
  isPending: boolean;
}

/** Reblog to the signed-in user's primary blog (comment + tags optional). */
export function useReblog(): ReblogState {
  const queryClient = useQueryClient();
  const signedIn = useAuthStore((s) => s.status === 'signedIn');
  const sessionBlog = useAuthStore((s) => s.user?.primaryBlog);
  const user = useUser();
  const targetBlog =
    sessionBlog ?? user.data?.blogs.find((b) => b.primary)?.name ?? user.data?.blogs[0]?.name;

  const mutation = useMutation({
    mutationFn: async ({
      item,
      comment,
      tags,
      blog,
    }: ReblogInput & { blog?: string; profileId: string | null }) => {
      if (!blog) throw new Error('No blog to reblog to');
      const parentTumblelogUuid =
        item.blogUuid ?? (await getBlogInfo(item.blogName)).uuid ?? item.blogName;
      return reblogRequest({
        blog,
        parentTumblelogUuid,
        parentPostId: item.postId,
        reblogKey: item.reblogKey,
        comment,
        tags,
      });
    },
    onSuccess: (_data, { blog, profileId }) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => undefined,
      );
      toast.success(`Reblogged to ${blog}`);
      const key = profileId ? dashboardQueryKey(profileId) : ['dashboard'];
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: () => toast.error("Couldn't reblog this post"),
  });

  const { mutateAsync, isPending } = mutation;
  const reblog = useCallback(
    async (input: ReblogInput): Promise<boolean> => {
      if (!signedIn) {
        toast.show('Sign in to reblog');
        return false;
      }
      try {
        await mutateAsync({
          ...input,
          blog: targetBlog,
          profileId: useAuthStore.getState().activeProfileId,
        });
        return true;
      } catch {
        return false;
      }
    },
    [signedIn, mutateAsync, targetBlog],
  );

  return { reblog, isPending };
}
