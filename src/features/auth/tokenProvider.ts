import {
  adaptTokenStoreToProfileStore,
  createMemoryProfileTokenStore,
  isExpiring,
  refreshToken as refreshTokenRequest,
  type ProfileTokenStore,
  type TokenSet,
  type TokenStore,
} from '@/api/auth';
import type { TokenProvider } from '@/api/client';
import { isApiError } from '@/api/errors';
import { createLogger } from '@/lib/log';
import { toast } from '@/ui/primitives/toastStore';

const logger = createLogger('tokens');

export const SIGNED_OUT_MESSAGE = 'Signed out — please sign in again';
export const LEGACY_PROFILE_ID = '__legacy__';
const MAX_ISSUED_TOKEN_RECORDS = 50;

export interface TokenManagerDeps {
  /** Legacy single-slot store (adapted automatically when `profileStore` is omitted). */
  store?: TokenStore;
  profileStore?: ProfileTokenStore;
  /** Exchanges a refresh token for a new token set (defaults to the real endpoint). */
  refresh?: (refreshToken: string) => Promise<TokenSet>;
  now?: () => number;
  /** Legacy sign-out callback when `onSessionExpired` is not provided. */
  signOut: () => Promise<void> | void;
  /** Called when a specific profile's session dies (400/401/403 on refresh or unrecoverable 401). */
  onSessionExpired?: (profileId: string) => Promise<void> | void;
}

export interface TokenManager extends TokenProvider {
  setActiveProfile(profileId: string | null): Promise<void>;
  activateLegacy(): Promise<void>;
  getActiveProfile(): string | null;
  loadProfileTokens(profileId: string): Promise<TokenSet | null>;
  saveProfileTokens(profileId: string, tokens: TokenSet): Promise<void>;
  removeProfileTokens(profileId: string): Promise<void>;
  loadLegacyTokens(): Promise<TokenSet | null>;
  clearLegacyTokens(): Promise<void>;
  clearAllTokens(profileIds: readonly string[]): Promise<void>;
  /** Load from the secure store for the active profile and return the cached tokens. */
  loadTokens(): Promise<TokenSet | null>;
  /** Persist and cache a new token set for the active profile (or legacy slot if none). */
  setTokens(tokens: TokenSet): Promise<void>;
  /** Forget tokens for the active profile (or legacy slot if none). Does not toast. */
  clearTokens(): Promise<void>;
  /** Synchronous peek: `true` unless tokens for the active profile are known to be absent. */
  hasTokens(): boolean;
}

/** Refresh-token rejections that mean "the session is dead" rather than "try again later". */
function isDeadSession(error: unknown): boolean {
  return isApiError(error) && [400, 401, 403].includes(error.status);
}

/**
 * `TokenProvider` for `setTokenProvider()`. Manages tokens for multiple saved profiles,
 * refreshing proactively when < 60 s remain and guarding against stale 401s after a profile
 * switch. Concurrent callers for the same profile share one in-flight refresh promise.
 */
export function createTokenManager(deps: TokenManagerDeps): TokenManager {
  const isLegacyCompat = !deps.profileStore && Boolean(deps.store);
  const profileStore: ProfileTokenStore = deps.profileStore
    ? deps.profileStore
    : deps.store
      ? adaptTokenStoreToProfileStore(deps.store)
      : createMemoryProfileTokenStore();
  const refreshRequest = deps.refresh ?? ((rt: string) => refreshTokenRequest(rt));
  const now = deps.now ?? Date.now;

  let activeProfileId: string | null = isLegacyCompat ? LEGACY_PROFILE_ID : null;
  const cache = new Map<string, TokenSet | null>();
  const loadedProfiles = new Set<string>();
  const inFlightLoads = new Map<string, Promise<TokenSet | null>>();
  const inFlightRefreshes = new Map<string, Promise<string | null>>();
  const issuedTokens = new Map<string, string>();
  const expiring = new Set<string>();

  const rememberToken = (accessToken: string, profileId: string) => {
    issuedTokens.delete(accessToken);
    issuedTokens.set(accessToken, profileId);
    while (issuedTokens.size > MAX_ISSUED_TOKEN_RECORDS) {
      const oldest = issuedTokens.keys().next().value;
      if (oldest === undefined) break;
      issuedTokens.delete(oldest);
    }
  };

  const forgetProfileTokens = (profileId: string) => {
    for (const [token, owner] of issuedTokens) {
      if (owner === profileId) issuedTokens.delete(token);
    }
  };

  const loadFromStore = (profileId: string): Promise<TokenSet | null> =>
    profileId === LEGACY_PROFILE_ID ? profileStore.loadLegacy() : profileStore.load(profileId);

  const saveToStore = (profileId: string, tokens: TokenSet): Promise<void> =>
    profileId === LEGACY_PROFILE_ID
      ? profileStore.saveLegacy(tokens)
      : profileStore.save(profileId, tokens);

  const removeFromStore = (profileId: string): Promise<void> =>
    profileId === LEGACY_PROFILE_ID ? profileStore.clearLegacy() : profileStore.remove(profileId);

  const loadProfileTokens = (profileId: string): Promise<TokenSet | null> => {
    if (loadedProfiles.has(profileId)) return Promise.resolve(cache.get(profileId) ?? null);
    const existing = inFlightLoads.get(profileId);
    if (existing) return existing;
    const pending = loadFromStore(profileId)
      .catch((error: unknown) => {
        logger.warn('Could not read stored tokens', error);
        return null;
      })
      .then((tokens) => {
        // A save/remove that finished while loading wins over the stored value.
        if (!loadedProfiles.has(profileId)) {
          cache.set(profileId, tokens);
          loadedProfiles.add(profileId);
        }
        inFlightLoads.delete(profileId);
        return cache.get(profileId) ?? null;
      });
    inFlightLoads.set(profileId, pending);
    return pending;
  };

  const saveProfileTokens = async (profileId: string, tokens: TokenSet): Promise<void> => {
    await saveToStore(profileId, tokens);
    cache.set(profileId, tokens);
    loadedProfiles.add(profileId);
    rememberToken(tokens.accessToken, profileId);
  };

  const removeProfileTokens = async (profileId: string): Promise<void> => {
    cache.set(profileId, null);
    loadedProfiles.add(profileId);
    forgetProfileTokens(profileId);
    await removeFromStore(profileId);
  };

  const loadLegacyTokens = (): Promise<TokenSet | null> => loadProfileTokens(LEGACY_PROFILE_ID);

  const clearLegacyTokens = (): Promise<void> => removeProfileTokens(LEGACY_PROFILE_ID);

  const clearAllTokens = async (profileIds: readonly string[]): Promise<void> => {
    for (const id of profileIds) {
      await removeProfileTokens(id);
    }
    await clearLegacyTokens();
  };

  const setActiveProfile = async (profileId: string | null): Promise<void> => {
    activeProfileId = profileId;
    if (profileId) {
      await loadProfileTokens(profileId);
    }
  };

  const expireSession = async (profileId: string): Promise<void> => {
    if (deps.onSessionExpired) {
      await deps.onSessionExpired(profileId);
      return;
    }
    toast.error(SIGNED_OUT_MESSAGE);
    await deps.signOut();
  };

  const doRefresh = async (profileId: string): Promise<string | null> => {
    const tokens = await loadProfileTokens(profileId);
    if (!tokens?.refreshToken) return null;
    try {
      const next = await refreshRequest(tokens.refreshToken);
      await saveProfileTokens(profileId, next);
      return activeProfileId === profileId ? next.accessToken : null;
    } catch (error) {
      if (isDeadSession(error)) {
        logger.warn('Refresh token rejected; ending session');
        if (!expiring.has(profileId)) {
          expiring.add(profileId);
          try {
            await expireSession(profileId);
          } finally {
            expiring.delete(profileId);
          }
        }
        return null;
      }
      throw error;
    }
  };

  const refresh = (failedToken?: string): Promise<string | null> => {
    const targetId = failedToken
      ? (issuedTokens.get(failedToken) ?? activeProfileId)
      : activeProfileId;
    if (!targetId || targetId !== activeProfileId) return Promise.resolve(null);
    const existing = inFlightRefreshes.get(targetId);
    if (existing) return existing;
    const pending = doRefresh(targetId).finally(() => {
      inFlightRefreshes.delete(targetId);
    });
    inFlightRefreshes.set(targetId, pending);
    return pending;
  };

  const getAccessToken = async (): Promise<string | null> => {
    const targetId = activeProfileId;
    if (!targetId) return null;
    const tokens = await loadProfileTokens(targetId);
    if (!tokens || activeProfileId !== targetId) return null;
    if (!isExpiring(tokens, now())) {
      rememberToken(tokens.accessToken, targetId);
      return tokens.accessToken;
    }
    if (!tokens.refreshToken) {
      if (tokens.expiresAt > now()) {
        rememberToken(tokens.accessToken, targetId);
        return tokens.accessToken;
      }
      return null;
    }
    try {
      return await refresh();
    } catch (error) {
      // Transient failure (offline…): the old token may still be good for a moment.
      if (tokens.expiresAt > now() && activeProfileId === targetId) {
        rememberToken(tokens.accessToken, targetId);
        return tokens.accessToken;
      }
      throw error;
    }
  };

  const onAuthFailure = (failedToken?: string): void => {
    const targetId = failedToken
      ? (issuedTokens.get(failedToken) ?? activeProfileId)
      : activeProfileId;
    if (!targetId || targetId !== activeProfileId) return;
    // Idempotent: a dead refresh already signed out, and guests never reach here.
    if (loadedProfiles.has(targetId) && cache.get(targetId) === null) return;
    if (expiring.has(targetId)) return;
    expiring.add(targetId);
    void Promise.resolve(expireSession(targetId))
      .catch((error: unknown) => logger.warn('Sign-out after auth failure failed', error))
      .finally(() => {
        expiring.delete(targetId);
      });
  };

  return {
    getAccessToken,
    refresh,
    onAuthFailure,
    setActiveProfile,
    activateLegacy: () => setActiveProfile(LEGACY_PROFILE_ID),
    getActiveProfile: () => activeProfileId,
    loadProfileTokens,
    saveProfileTokens,
    removeProfileTokens,
    loadLegacyTokens,
    clearLegacyTokens,
    clearAllTokens,
    loadTokens: () => (activeProfileId ? loadProfileTokens(activeProfileId) : loadLegacyTokens()),
    setTokens: (tokens) =>
      activeProfileId
        ? saveProfileTokens(activeProfileId, tokens)
        : saveProfileTokens(LEGACY_PROFILE_ID, tokens),
    clearTokens: async () => {
      if (activeProfileId) await removeProfileTokens(activeProfileId);
      else await clearLegacyTokens();
      if (!isLegacyCompat) activeProfileId = null;
    },
    hasTokens: () =>
      activeProfileId !== null &&
      (!loadedProfiles.has(activeProfileId) || cache.get(activeProfileId) !== null),
  };
}
