import { useQuery } from '@tanstack/react-query';

import { getUserInfo } from '@/api/endpoints/user';
import { MINUTE } from '@/lib/queryClient';

import { useAuthStore } from './authStore';
import { userQueryKey } from './queryKeys';
import { toSessionUser } from './sessionUser';

export const USER_QUERY_KEY = ['user'] as const;

/** `/user/info` for the signed-in profile (disabled for guests). Keeps the auth store in sync. */
export function useUser() {
  const signedIn = useAuthStore((s) => s.status === 'signedIn');
  const activeProfileId = useAuthStore((s) => s.activeProfileId);
  const profileId = activeProfileId ?? '';
  return useQuery({
    queryKey: userQueryKey(profileId),
    queryFn: async ({ signal }) => {
      const info = await getUserInfo(signal);
      if (useAuthStore.getState().activeProfileId === profileId) {
        useAuthStore.getState().setUser(toSessionUser(info));
      }
      return info;
    },
    enabled: signedIn && profileId.length > 0,
    staleTime: 10 * MINUTE,
  });
}
