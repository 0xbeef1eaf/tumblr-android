import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { setActiveProfileScope } from '@/lib/profileScope';
import { zustandStorage } from '@/lib/storage';

/**
 * Session state. Only non-secret data is persisted here (MMKV); tokens live in
 * SecureStore via `secureProfileTokenStore` (src/api/auth.ts).
 */
export type SessionStatus = 'guest' | 'loading' | 'signedIn';

export interface SessionUser {
  name: string;
  primaryBlog?: string;
  primaryBlogUuid?: string;
  avatarUrl?: string;
}

export interface TumblrProfile {
  id: string;
  user: SessionUser;
}

export function profileIdForUser(
  user: Pick<SessionUser, 'name' | 'primaryBlog' | 'primaryBlogUuid'>,
): string {
  const uuid = user.primaryBlogUuid?.trim();
  if (uuid) return uuid;
  const handle = (user.name || user.primaryBlog || '').trim().toLowerCase();
  return handle || 'default';
}

export function findMatchingProfile(
  profiles: readonly TumblrProfile[],
  user: Pick<SessionUser, 'name' | 'primaryBlogUuid'>,
): TumblrProfile | undefined {
  const uuid = user.primaryBlogUuid?.trim();
  if (uuid) {
    const byUuid = profiles.find((p) => p.user.primaryBlogUuid?.trim() === uuid);
    if (byUuid) return byUuid;
  }
  const name = user.name.trim().toLowerCase();
  if (name) {
    return profiles.find((p) => p.user.name.trim().toLowerCase() === name);
  }
  return undefined;
}

export interface AuthState {
  status: SessionStatus;
  user: SessionUser | null;
  profiles: TumblrProfile[];
  activeProfileId: string | null;
  /** True when SecureStore is believed to hold tokens (a hint for bootstrapping). */
  hasStoredTokens: boolean;
  setLoading: () => void;
  setSignedIn: (user: SessionUser, profileId?: string) => void;
  setUser: (user: SessionUser | null) => void;
  selectProfile: (profileId: string) => void;
  /** Switch to guest browsing while keeping saved profiles intact. */
  setGuestMode: () => void;
  /** Remove one profile; switches to `nextActiveId` or guest when removing the active profile. */
  removeProfile: (profileId: string, nextActiveId?: string | null) => void;
  /** Full reset: clears active session and all saved profiles. */
  setGuest: () => void;
}

export const AUTH_STORE_KEY = 'tumblr-gallery.auth';

function upsertProfile(
  profiles: readonly TumblrProfile[],
  user: SessionUser,
  explicitId?: string,
): { id: string; profiles: TumblrProfile[] } {
  const matchById = explicitId ? profiles.find((p) => p.id === explicitId) : undefined;
  const matchByUser = findMatchingProfile(profiles, user);
  const target = matchById ?? matchByUser;
  const id = explicitId?.trim() || target?.id || profileIdForUser(user);
  const entry: TumblrProfile = { id, user };
  const duplicateIds = new Set<string>([id, ...(matchByUser ? [matchByUser.id] : [])]);

  let replaced = false;
  const next: TumblrProfile[] = [];
  for (const profile of profiles) {
    if (duplicateIds.has(profile.id)) {
      if (!replaced) {
        next.push(entry);
        replaced = true;
      }
    } else {
      next.push(profile);
    }
  }
  if (!replaced) next.push(entry);
  return { id, profiles: next };
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      status: 'guest',
      user: null,
      profiles: [],
      activeProfileId: null,
      hasStoredTokens: false,
      setLoading: () => set({ status: 'loading' }),
      setSignedIn: (user, profileId) => {
        let resolvedId = profileId?.trim() || '';
        set((state) => {
          const updated = upsertProfile(state.profiles, user, profileId);
          resolvedId = updated.id;
          return {
            status: 'signedIn',
            user,
            profiles: updated.profiles,
            activeProfileId: updated.id,
            hasStoredTokens: true,
          };
        });
        setActiveProfileScope(resolvedId);
      },
      setUser: (user) =>
        set((state) => {
          if (!user) return { user: null };
          const activeId = state.activeProfileId;
          const profiles = activeId
            ? state.profiles.map((p) => (p.id === activeId ? { ...p, user } : p))
            : state.profiles;
          return { user, profiles };
        }),
      selectProfile: (profileId) => {
        let selectedUser: SessionUser | null = null;
        set((state) => {
          const found = state.profiles.find((p) => p.id === profileId);
          if (!found) return state;
          selectedUser = found.user;
          return {
            status: 'signedIn',
            user: found.user,
            activeProfileId: found.id,
            hasStoredTokens: true,
          };
        });
        if (selectedUser) setActiveProfileScope(profileId);
      },
      setGuestMode: () => {
        setActiveProfileScope(null);
        set({
          status: 'guest',
          user: null,
          activeProfileId: null,
          hasStoredTokens: false,
        });
      },
      removeProfile: (profileId, nextActiveId) => {
        let nextScope: string | null | undefined;
        set((state) => {
          const profiles = state.profiles.filter((p) => p.id !== profileId);
          if (state.activeProfileId !== profileId) {
            return { profiles };
          }
          const next = nextActiveId ? profiles.find((p) => p.id === nextActiveId) : undefined;
          if (next) {
            nextScope = next.id;
            return {
              profiles,
              status: 'signedIn',
              user: next.user,
              activeProfileId: next.id,
              hasStoredTokens: true,
            };
          }
          nextScope = null;
          return {
            profiles,
            status: 'guest',
            user: null,
            activeProfileId: null,
            hasStoredTokens: false,
          };
        });
        if (nextScope !== undefined) {
          setActiveProfileScope(nextScope);
        }
      },
      setGuest: () => {
        setActiveProfileScope(null);
        set({
          status: 'guest',
          user: null,
          profiles: [],
          activeProfileId: null,
          hasStoredTokens: false,
        });
      },
    }),
    {
      name: AUTH_STORE_KEY,
      version: 2,
      storage: createJSONStorage(() => zustandStorage),
      // `status` is never persisted: every launch starts as guest until tokens are verified.
      partialize: (state) => ({
        user: state.user,
        hasStoredTokens: state.hasStoredTokens,
        profiles: state.profiles,
        activeProfileId: state.activeProfileId,
      }),
      migrate: (persistedState: unknown, version: number) => {
        const raw = (persistedState ?? {}) as {
          user?: SessionUser | null;
          hasStoredTokens?: boolean;
          profiles?: TumblrProfile[];
          activeProfileId?: string | null;
        };
        if (version < 2) {
          if (raw.user && raw.hasStoredTokens) {
            const id = profileIdForUser(raw.user);
            return {
              user: raw.user,
              hasStoredTokens: true,
              profiles: [{ id, user: raw.user }],
              activeProfileId: id,
            };
          }
          return {
            user: null,
            hasStoredTokens: false,
            profiles: [],
            activeProfileId: null,
          };
        }
        return {
          user: raw.user ?? null,
          hasStoredTokens: Boolean(raw.hasStoredTokens),
          profiles: Array.isArray(raw.profiles) ? raw.profiles : [],
          activeProfileId: raw.activeProfileId ?? null,
        };
      },
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<AuthState>;
        const profiles = Array.isArray(persisted.profiles) ? persisted.profiles : [];
        const activeProfileId =
          persisted.activeProfileId && profiles.some((p) => p.id === persisted.activeProfileId)
            ? persisted.activeProfileId
            : null;
        const activeUser = activeProfileId
          ? (profiles.find((p) => p.id === activeProfileId)?.user ?? persisted.user ?? null)
          : null;
        setActiveProfileScope(activeProfileId);
        return {
          ...currentState,
          user: activeUser,
          profiles,
          activeProfileId,
          hasStoredTokens: activeProfileId !== null && Boolean(persisted.hasStoredTokens),
        };
      },
    },
  ),
);
