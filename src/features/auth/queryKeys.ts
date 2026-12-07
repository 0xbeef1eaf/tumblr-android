export const DEFAULT_LOCAL_LIKES_HISTORY = 200;

export const userQueryKey = (profileId: string) => ['user', profileId] as const;

export const dashboardQueryKey = (profileId: string) => ['dashboard', profileId] as const;

export const forYouQueryKey = (
  profileId: string,
  localPicks: boolean,
  likesHistory = DEFAULT_LOCAL_LIKES_HISTORY,
) =>
  localPicks
    ? (['forYou', profileId, 'mixed', likesHistory] as const)
    : (['forYou', profileId, 'tumblr'] as const);

export const likesQueryKey = (profileId: string) => ['likes', profileId] as const;

export const followingQueryKey = (profileId: string) => ['following', profileId] as const;

export const notificationsQueryKey = (profileId: string, blog: string, filter: string) =>
  ['notifications', profileId, blog, filter] as const;
