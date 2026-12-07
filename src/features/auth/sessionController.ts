import type { QueryClient } from '@tanstack/react-query';

import {
  assertSignInConfigured,
  AuthConfigError,
  exchangeCode as exchangeCodeRequest,
  OAuthError,
  secureProfileTokenStore,
  type ProfileTokenStore,
  type TokenSet,
  type TokenStore,
} from '@/api/auth';
import { getUserInfo } from '@/api/endpoints/user';
import { isApiError } from '@/api/errors';
import type { UserInfo } from '@/api/schemas/user';
import { openSettings } from '@/features/credentials/navigation';
import { useRevealStore } from '@/features/gallery/revealStore';
import { clearSeenForProfile, migrateLegacySeenToProfile } from '@/features/gallery/seenStore';
import { useViewerStore } from '@/features/gallery/viewerStore';
import { useSearchHistoryStore } from '@/features/search/searchHistoryStore';
import { useSettingsStore } from '@/features/settings/settingsStore';
import { resetTimelineSearchFallback } from '@/features/tag/useTaggedPosts';
import { createLogger } from '@/lib/log';
import { queryClient as defaultQueryClient } from '@/lib/queryClient';
import { toast } from '@/ui/primitives/toastStore';

import { findMatchingProfile, profileIdForUser, useAuthStore } from './authStore';
import { useInteractionStore } from './interactionStore';
import { authorize, type AuthorizeResult } from './oauth';
import { userQueryKey } from './queryKeys';
import { toSessionUser } from './sessionUser';
import {
  createTokenManager,
  LEGACY_PROFILE_ID,
  SIGNED_OUT_MESSAGE,
  type TokenManager,
} from './tokenProvider';

const logger = createLogger('session');

/** Query roots that belong to the signed-in user and are dropped on sign-out. */
export const USER_SCOPED_QUERY_ROOTS = [
  'dashboard',
  'forYou',
  'likes',
  'user',
  'following',
  'suggestedBlogs',
  'notifications',
  /** For You local picks: the interest profile and ranked rounds (`localPicks.ts`). */
  'recs',
] as const;

/**
 * Public reads that are fetched with the session's token when there is one (`auth: 'auto'`),
 * so their pages carry the viewer's `liked`/`followed`. Dropped/reset when the viewer changes.
 */
export const VIEWER_DEPENDENT_QUERY_ROOTS = ['post', 'blog', 'tagged'] as const;

const hasRoot = (roots: readonly string[]) => (query: { queryKey: readonly unknown[] }) =>
  typeof query.queryKey[0] === 'string' && roots.includes(query.queryKey[0]);

/**
 * Drop or reset public queries whose `liked`/`followed` flags depend on the active viewer:
 * inactive queries are removed; active on-screen queries reset and refetch for the new viewer.
 */
export function resetViewerDependentQueries(client: QueryClient): void {
  const viewerDependent = hasRoot(VIEWER_DEPENDENT_QUERY_ROOTS);
  client.removeQueries({ predicate: viewerDependent, type: 'inactive' });
  void client.resetQueries({ predicate: viewerDependent, type: 'active' });
}

/** Drop cached queries belonging to one specific profile (leaves other profiles' caches intact). */
export function removeProfileQueries(client: QueryClient, profileId: string): void {
  client.removeQueries({
    predicate: (query) => {
      const root = query.queryKey[0];
      if (
        typeof root !== 'string' ||
        !(USER_SCOPED_QUERY_ROOTS as readonly string[]).includes(root)
      )
        return false;
      return query.queryKey.length === 1 || query.queryKey[1] === profileId;
    },
  });
}

/**
 * Drop everything fetched for signed-in users: user-scoped roots entirely and viewer-dependent
 * roots reset/removed.
 */
export function removeUserQueries(client: QueryClient): void {
  client.removeQueries({ predicate: hasRoot(USER_SCOPED_QUERY_ROOTS) });
  resetViewerDependentQueries(client);
}

export interface SessionControllerDeps {
  store?: TokenStore;
  profileStore?: ProfileTokenStore;
  authorize?: (options?: { freshSession?: boolean }) => Promise<AuthorizeResult>;
  exchangeCode?: (code: string, redirectUri: string) => Promise<TokenSet>;
  refresh?: (refreshToken: string) => Promise<TokenSet>;
  fetchUser?: (tokens?: TokenSet) => Promise<UserInfo>;
  now?: () => number;
  /** Throws `AuthConfigError` when sign-in cannot complete; checked before the sign-in WebView opens. */
  checkConfig?: () => void;
}

export interface SessionController {
  tokens: TokenManager;
  attachQueryClient(client: QueryClient): void;
  /** Restore the stored session; waits for `ready` (the credentials load) first. */
  bootstrap(ready?: Promise<unknown>): Promise<void>;
  signIn(options?: { freshSession?: boolean }): Promise<void>;
  addProfile(): Promise<void>;
  switchProfile(profileId: string): Promise<void>;
  switchToGuest(): Promise<void>;
  signOut(profileId?: string): Promise<void>;
  signOutAll(): Promise<void>;
}

function signInErrorMessage(error: unknown): string {
  if (error instanceof AuthConfigError) return error.message;
  if (error instanceof OAuthError) {
    return error.code === 'access_denied'
      ? 'Sign-in was cancelled'
      : 'Sign-in failed. Please try again.';
  }
  if (isApiError(error)) return 'Tumblr rejected the sign-in. Please try again.';
  return 'Sign-in failed. Check your connection and try again.';
}

function resetTransientSessionState(): void {
  useInteractionStore.getState().reset();
  useRevealStore.getState().reset();
  useViewerStore.getState().close();
  useViewerStore.getState().clearReturn();
  resetTimelineSearchFallback();
}

function migrateLegacyDataToProfile(profileId: string): void {
  migrateLegacySeenToProfile(profileId);
  useSearchHistoryStore.getState().migrateLegacyToProfile(profileId);
  useSettingsStore.getState().migrateLegacyToProfile(profileId);
}

function clearProfileLocalData(profileId: string): void {
  clearSeenForProfile(profileId);
  useSearchHistoryStore.getState().clearProfile(profileId);
  useSettingsStore.getState().clearProfileSettings(profileId);
}

export function createSessionController(deps: SessionControllerDeps = {}): SessionController {
  const fetchUser =
    deps.fetchUser ??
    ((explicitTokens?: TokenSet) =>
      explicitTokens ? getUserInfo(undefined, explicitTokens.accessToken) : getUserInfo());
  const runAuthorize = deps.authorize ?? ((opts) => authorize(opts));
  const exchange = deps.exchangeCode ?? ((code, uri) => exchangeCodeRequest(code, uri));
  const checkConfig = deps.checkConfig ?? (() => assertSignInConfigured());
  let client: QueryClient = defaultQueryClient;
  let signInInFlight: Promise<void> | null = null;

  const removeProfileSession = async (
    targetId: string | null | undefined,
    reason: 'signOut' | 'expired' | 'silent',
  ): Promise<void> => {
    const auth = useAuthStore.getState();
    const pid = targetId && targetId !== LEGACY_PROFILE_ID ? targetId : auth.activeProfileId;
    if (!pid) {
      await client.cancelQueries();
      await tokens.clearTokens();
      await tokens.setActiveProfile(null);
      useAuthStore.getState().setGuest();
      resetTransientSessionState();
      removeUserQueries(client);
      if (reason === 'expired') toast.error(SIGNED_OUT_MESSAGE);
      return;
    }

    const targetProfile = auth.profiles.find((p) => p.id === pid);
    const targetLabel = targetProfile?.user.primaryBlog ?? targetProfile?.user.name;
    const wasActive = auth.activeProfileId === pid;

    if (wasActive) {
      await client.cancelQueries();
    }

    await tokens.removeProfileTokens(pid);
    clearProfileLocalData(pid);

    if (!wasActive) {
      useAuthStore.getState().removeProfile(pid);
      removeProfileQueries(client, pid);
      if (reason === 'signOut') {
        toast.show(targetLabel ? `Removed ${targetLabel}` : 'Profile removed');
      }
      return;
    }

    // Active profile was removed: fall back to another saved profile with valid tokens if one exists.
    const candidates = auth.profiles.filter((p) => p.id !== pid);
    let nextProfile = null;
    for (const candidate of candidates) {
      const candidateTokens = await tokens.loadProfileTokens(candidate.id);
      if (candidateTokens) {
        nextProfile = candidate;
        break;
      }
      useAuthStore.getState().removeProfile(candidate.id);
      clearProfileLocalData(candidate.id);
      removeProfileQueries(client, candidate.id);
    }

    if (nextProfile) {
      await tokens.setActiveProfile(nextProfile.id);
      resetTransientSessionState();
      useAuthStore.getState().removeProfile(pid, nextProfile.id);
      removeProfileQueries(client, pid);
      resetViewerDependentQueries(client);
      const nextLabel = nextProfile.user.primaryBlog ?? nextProfile.user.name;
      if (reason === 'expired') {
        toast.error(
          targetLabel && nextLabel
            ? `${targetLabel}’s session expired — switched to ${nextLabel}`
            : SIGNED_OUT_MESSAGE,
        );
      } else {
        toast.show(
          targetLabel && nextLabel
            ? `Signed out of ${targetLabel} — switched to ${nextLabel}`
            : nextLabel
              ? `Switched to ${nextLabel}`
              : 'Signed out',
        );
      }
      return;
    }

    await tokens.setActiveProfile(null);
    await tokens.clearLegacyTokens();
    resetTransientSessionState();
    useAuthStore.getState().removeProfile(pid, null);
    removeUserQueries(client);
    if (reason === 'expired') {
      toast.error(SIGNED_OUT_MESSAGE);
    }
  };

  const signOut = (profileId?: string): Promise<void> => removeProfileSession(profileId, 'signOut');

  const tokens = createTokenManager({
    store: deps.store,
    profileStore: deps.profileStore ?? (deps.store ? undefined : secureProfileTokenStore),
    refresh: deps.refresh,
    now: deps.now,
    signOut: () => removeProfileSession(undefined, 'signOut'),
    onSessionExpired: (profileId) => removeProfileSession(profileId, 'expired'),
  });

  const applyUser = (info: UserInfo, firstTime: boolean, profileId?: string): string => {
    const user = toSessionUser(info);
    const auth = useAuthStore.getState();
    const pid = profileId ?? findMatchingProfile(auth.profiles, user)?.id ?? profileIdForUser(user);
    if (firstTime) auth.setSignedIn(user, pid);
    else auth.setUser(user);
    client.setQueryData(userQueryKey(pid), info);
    return pid;
  };

  const bootstrap = async (ready?: Promise<unknown>): Promise<void> => {
    const auth = useAuthStore.getState();
    auth.setLoading();
    // Token refresh needs the consumer key/secret, so credentials load first.
    await ready?.catch(() => undefined);

    const { activeProfileId, profiles } = useAuthStore.getState();

    // User intentionally switched to guest browsing while keeping saved profiles.
    if (activeProfileId === null && profiles.length > 0) {
      await tokens.setActiveProfile(null);
      useAuthStore.getState().setGuestMode();
      return;
    }

    if (activeProfileId !== null) {
      let stored = await tokens.loadProfileTokens(activeProfileId);
      if (!stored) {
        const legacy = await tokens.loadLegacyTokens();
        if (legacy) {
          await tokens.saveProfileTokens(activeProfileId, legacy);
          await tokens.clearLegacyTokens();
          migrateLegacyDataToProfile(activeProfileId);
          stored = legacy;
        }
      }

      if (stored) {
        await tokens.setActiveProfile(activeProfileId);
        const hintProfile =
          profiles.find((p) => p.id === activeProfileId) ?? useAuthStore.getState().profiles[0];
        const hint = hintProfile?.user ?? useAuthStore.getState().user;
        if (hint) useAuthStore.getState().setSignedIn(hint, activeProfileId);
        try {
          const info = await fetchUser();
          if (tokens.getActiveProfile() === activeProfileId && tokens.hasTokens()) {
            applyUser(info, !hint, activeProfileId);
          }
        } catch (error) {
          if (tokens.getActiveProfile() !== activeProfileId || !tokens.hasTokens()) return;
          logger.warn('Could not verify the stored session', error);
          if (!hint) useAuthStore.getState().setSignedIn({ name: '' }, activeProfileId);
        }
        return;
      }

      // Stored tokens for activeProfileId vanished: drop the stale entry and try another saved profile.
      useAuthStore.getState().removeProfile(activeProfileId, null);
      for (const candidate of useAuthStore.getState().profiles) {
        const candidateTokens = await tokens.loadProfileTokens(candidate.id);
        if (!candidateTokens) {
          useAuthStore.getState().removeProfile(candidate.id, null);
          continue;
        }
        await tokens.setActiveProfile(candidate.id);
        useAuthStore.getState().selectProfile(candidate.id);
        try {
          const info = await fetchUser();
          if (tokens.getActiveProfile() === candidate.id && tokens.hasTokens()) {
            applyUser(info, false, candidate.id);
          }
        } catch (error) {
          if (tokens.getActiveProfile() !== candidate.id || !tokens.hasTokens()) return;
          logger.warn('Could not verify the stored session', error);
        }
        return;
      }

      await tokens.setActiveProfile(null);
      useAuthStore.getState().setGuestMode();
      return;
    }

    // No profiles persisted yet: check for legacy v0.2.9 tokens to migrate.
    await tokens.setActiveProfile(null);
    const legacy = await tokens.loadLegacyTokens();
    if (!legacy) {
      useAuthStore.getState().setGuest();
      return;
    }

    await tokens.activateLegacy();
    try {
      const info = await fetchUser();
      if (!tokens.hasTokens()) return;
      const verifiedTokens = (await tokens.loadLegacyTokens()) ?? legacy;
      const user = toSessionUser(info);
      const pid = profileIdForUser(user);
      await tokens.saveProfileTokens(pid, verifiedTokens);
      await tokens.clearLegacyTokens();
      await tokens.setActiveProfile(pid);
      migrateLegacyDataToProfile(pid);
      applyUser(info, true, pid);
    } catch (error) {
      if (!tokens.hasTokens()) return;
      if (isApiError(error) && [400, 401, 403].includes(error.status)) {
        await tokens.clearLegacyTokens();
        await tokens.setActiveProfile(null);
        useAuthStore.getState().setGuest();
        return;
      }
      logger.warn('Could not verify the stored session', error);
      const fallbackPid = 'default';
      await tokens.saveProfileTokens(fallbackPid, legacy);
      await tokens.clearLegacyTokens();
      await tokens.setActiveProfile(fallbackPid);
      useAuthStore.getState().setSignedIn({ name: '' }, fallbackPid);
    }
  };

  const doSignIn = async (options?: { freshSession?: boolean }): Promise<void> => {
    try {
      checkConfig();
    } catch (error) {
      // Missing key/secret: nothing to undo, just point the user at Settings.
      toast.error(signInErrorMessage(error), {
        durationMs: 6000,
        action: { label: 'Settings', onPress: openSettings },
      });
      return;
    }

    const existingProfiles = useAuthStore.getState().profiles;
    const wasSignedIn = useAuthStore.getState().status === 'signedIn';
    const freshSession = options?.freshSession ?? existingProfiles.length > 0;

    try {
      const result = await runAuthorize({ freshSession });
      if (result.status === 'cancelled') return;
      const newTokens = await exchange(result.code, result.redirectUri);
      // Verify the new token directly before touching the active profile or query cache.
      const info = await fetchUser(newTokens);
      const user = toSessionUser(info);
      const currentProfiles = useAuthStore.getState().profiles;
      const existing = findMatchingProfile(currentProfiles, user);
      const pid = existing?.id ?? profileIdForUser(user);
      const isFirstEver = currentProfiles.length === 0;

      await client.cancelQueries();
      await tokens.saveProfileTokens(pid, newTokens);
      await tokens.setActiveProfile(pid);
      if (isFirstEver) migrateLegacyDataToProfile(pid);
      resetTransientSessionState();
      resetViewerDependentQueries(client);
      applyUser(info, true, pid);

      const label = user.primaryBlog ?? user.name;
      if (isFirstEver) {
        toast.success('Signed in to Tumblr');
      } else if (!existing) {
        toast.success(label ? `Added ${label}` : 'Added Tumblr profile');
      } else {
        toast.success(label ? `Signed in as ${label}` : 'Signed in to Tumblr');
      }
    } catch (error) {
      logger.warn('Sign-in failed', error);
      if (!wasSignedIn && existingProfiles.length === 0) {
        await tokens.clearTokens();
        useAuthStore.getState().setGuest();
      }
      toast.error(signInErrorMessage(error));
    }
  };

  const signIn = (options?: { freshSession?: boolean }): Promise<void> => {
    signInInFlight ??= doSignIn(options).finally(() => {
      signInInFlight = null;
    });
    return signInInFlight;
  };

  const addProfile = (): Promise<void> => signIn({ freshSession: true });

  const switchProfile = async (profileId: string): Promise<void> => {
    const auth = useAuthStore.getState();
    const profile = auth.profiles.find((p) => p.id === profileId);
    if (!profile) return;
    if (auth.activeProfileId === profileId && auth.status === 'signedIn') return;

    const stored = await tokens.loadProfileTokens(profileId);
    if (!stored) {
      const label = profile.user.primaryBlog ?? profile.user.name;
      toast.error(
        label ? `Session for ${label} is missing — please sign in again` : SIGNED_OUT_MESSAGE,
      );
      await removeProfileSession(profileId, 'silent');
      return;
    }

    await client.cancelQueries();
    await tokens.setActiveProfile(profileId);
    resetTransientSessionState();
    resetViewerDependentQueries(client);
    useAuthStore.getState().selectProfile(profileId);
    const label = profile.user.primaryBlog ?? profile.user.name;
    toast.success(label ? `Switched to ${label}` : 'Switched profile');
  };

  const switchToGuest = async (): Promise<void> => {
    const auth = useAuthStore.getState();
    if (auth.status === 'guest' && auth.activeProfileId === null) return;
    await client.cancelQueries();
    await tokens.setActiveProfile(null);
    resetTransientSessionState();
    resetViewerDependentQueries(client);
    useAuthStore.getState().setGuestMode();
    toast.show('Browsing as guest');
  };

  const signOutAll = async (): Promise<void> => {
    await client.cancelQueries();
    const ids = useAuthStore.getState().profiles.map((p) => p.id);
    await tokens.clearAllTokens(ids);
    await tokens.setActiveProfile(null);
    useAuthStore.getState().setGuest();
    resetTransientSessionState();
    removeUserQueries(client);
  };

  return {
    tokens,
    attachQueryClient: (next) => {
      client = next;
    },
    bootstrap,
    signIn,
    addProfile,
    switchProfile,
    switchToGuest,
    signOut,
    signOutAll,
  };
}

/** The app-wide session. Tests build their own with `createSessionController`. */
export const sessionController = createSessionController();
