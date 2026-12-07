import { act, renderHook } from '@testing-library/react-native';

import { GUEST_PROFILE_SCOPE, getActiveProfileScope } from '@/lib/profileScope';
import { appStorage } from '@/lib/storage';
import { useToastStore } from '@/ui/primitives/toastStore';

import { AUTH_STORE_KEY, profileIdForUser, useAuthStore } from './authStore';
import { useSession } from './useSession';

beforeEach(() => {
  useAuthStore.getState().setGuest();
  useToastStore.getState().clear();
});

describe('authStore', () => {
  it('starts as guest', () => {
    expect(useAuthStore.getState()).toMatchObject({
      status: 'guest',
      user: null,
      profiles: [],
      activeProfileId: null,
    });
    expect(getActiveProfileScope()).toBe(GUEST_PROFILE_SCOPE);
  });

  it('persists only non-secret fields (never status)', () => {
    useAuthStore.getState().setSignedIn({ name: 'pixelwanderer', primaryBlog: 'pixelwanderer' });
    const persisted = JSON.parse(appStorage.getString(AUTH_STORE_KEY) ?? '{}');
    expect(persisted.state).toEqual({
      user: { name: 'pixelwanderer', primaryBlog: 'pixelwanderer' },
      hasStoredTokens: true,
      profiles: [
        {
          id: 'pixelwanderer',
          user: { name: 'pixelwanderer', primaryBlog: 'pixelwanderer' },
        },
      ],
      activeProfileId: 'pixelwanderer',
    });
    expect(persisted.version).toBe(2);
    expect(JSON.stringify(persisted)).not.toMatch(/token"?:\s*"/i);
  });

  it('migrates v1 persisted auth state into a single profile', async () => {
    appStorage.set(
      AUTH_STORE_KEY,
      JSON.stringify({
        state: {
          user: { name: 'ann', primaryBlog: 'annsblog', primaryBlogUuid: 't:ann' },
          hasStoredTokens: true,
        },
        version: 1,
      }),
    );
    await useAuthStore.persist.rehydrate();
    expect(useAuthStore.getState()).toMatchObject({
      activeProfileId: 't:ann',
      hasStoredTokens: true,
      user: { name: 'ann', primaryBlog: 'annsblog', primaryBlogUuid: 't:ann' },
      profiles: [
        {
          id: 't:ann',
          user: { name: 'ann', primaryBlog: 'annsblog', primaryBlogUuid: 't:ann' },
        },
      ],
    });
    expect(getActiveProfileScope()).toBe('t:ann');
  });

  it('deduplicates profiles, supports guest mode while preserving profiles, and updates scope', () => {
    const store = useAuthStore.getState();
    store.setSignedIn({ name: 'alice', primaryBlog: 'alice', primaryBlogUuid: 't:alice' });
    store.setSignedIn({ name: 'bob', primaryBlog: 'bob', primaryBlogUuid: 't:bob' });
    // Re-signing in with alice (case-insensitive / matching uuid) updates in place.
    store.setSignedIn({
      name: 'Alice',
      primaryBlog: 'alice-new',
      primaryBlogUuid: 't:alice',
    });

    expect(useAuthStore.getState().profiles.map((p) => p.id)).toEqual(['t:alice', 't:bob']);
    expect(useAuthStore.getState().profiles[0]?.user.primaryBlog).toBe('alice-new');
    expect(getActiveProfileScope()).toBe('t:alice');

    store.selectProfile('t:bob');
    expect(useAuthStore.getState()).toMatchObject({
      status: 'signedIn',
      activeProfileId: 't:bob',
      user: { name: 'bob' },
    });
    expect(getActiveProfileScope()).toBe('t:bob');

    store.setGuestMode();
    expect(useAuthStore.getState()).toMatchObject({
      status: 'guest',
      user: null,
      activeProfileId: null,
      hasStoredTokens: false,
    });
    expect(useAuthStore.getState().profiles).toHaveLength(2);
    expect(getActiveProfileScope()).toBe(GUEST_PROFILE_SCOPE);

    store.selectProfile('t:bob');
    store.removeProfile('t:alice'); // inactive removal keeps bob active
    expect(useAuthStore.getState().activeProfileId).toBe('t:bob');
    store.removeProfile('t:bob', null);
    expect(useAuthStore.getState()).toMatchObject({ status: 'guest', profiles: [] });
  });

  it('setGuest clears the user and all profiles', () => {
    useAuthStore.getState().setSignedIn({ name: 'x' });
    useAuthStore.getState().setGuest();
    expect(useAuthStore.getState()).toMatchObject({
      status: 'guest',
      user: null,
      profiles: [],
      activeProfileId: null,
      hasStoredTokens: false,
    });
  });

  it('derives stable profile ids', () => {
    expect(profileIdForUser({ name: 'a', primaryBlogUuid: 't:123' })).toBe('t:123');
    expect(profileIdForUser({ name: 'Alice' })).toBe('alice');
    expect(profileIdForUser({ name: '', primaryBlog: 'MyBlog' })).toBe('myblog');
  });
});

describe('useSession', () => {
  it('returns guest by default', async () => {
    const { result } = await renderHook(() => useSession());
    expect(result.current.status).toBe('guest');
    expect(result.current.user).toBeNull();
    expect(result.current.profiles).toEqual([]);
    expect(result.current.activeProfileId).toBeNull();
  });

  it('reflects the store and signs out', async () => {
    const { result } = await renderHook(() => useSession());
    await act(async () => {
      useAuthStore.getState().setSignedIn({ name: 'pixelwanderer' });
    });
    expect(result.current.status).toBe('signedIn');
    expect(result.current.profiles).toHaveLength(1);
    expect(result.current.activeProfileId).toBe('pixelwanderer');
    await act(async () => {
      await result.current.signOut();
    });
    expect(result.current.status).toBe('guest');
    expect(result.current.profiles).toEqual([]);
  });
});
