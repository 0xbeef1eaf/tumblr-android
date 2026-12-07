import { QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import {
  AuthConfigError,
  createMemoryProfileTokenStore,
  createMemoryTokenStore,
  OAUTH_REDIRECT_URI,
  OAuthError,
  type TokenSet,
} from '@/api/auth';
import { getTokenProvider, setTokenProvider } from '@/api/client';
import { UserInfoResponseSchema, UserInfoSchema, type UserInfo } from '@/api/schemas/user';
import {
  clearSeen,
  clearSeenForProfile,
  markSeen,
  resetSeenForTest,
  seenAt,
} from '@/features/gallery/seenStore';
import { useViewerStore } from '@/features/gallery/viewerStore';
import { useSearchHistoryStore } from '@/features/search/searchHistoryStore';
import { useSettingsStore } from '@/features/settings/settingsStore';
import { setActiveProfileScope } from '@/lib/profileScope';
import { fixtures } from '@/test/msw';
import { createTestQueryClient } from '@/test/render';
import { useToastStore } from '@/ui/primitives/toastStore';

import { AuthProvider } from './AuthProvider';
import { useAuthStore } from './authStore';
import { useInteractionStore } from './interactionStore';
import { dashboardQueryKey, forYouQueryKey, likesQueryKey, userQueryKey } from './queryKeys';
import {
  createSessionController,
  sessionController,
  USER_SCOPED_QUERY_ROOTS,
} from './sessionController';

const userInfo = UserInfoResponseSchema.parse(fixtures.userInfo.response).user;
const userPid = 't:Px1Wq2Er3Ty4Ui5Op6As7D';
const secondUserInfo: UserInfo = UserInfoSchema.parse({
  name: 'seconduser',
  blogs: [
    {
      name: 'secondblog',
      uuid: 't:SecondBlogUuid1234',
      primary: true,
      avatar: [],
      is_adult: false,
      is_nsfw: false,
    },
  ],
});
const secondPid = 't:SecondBlogUuid1234';

const tokens: TokenSet = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 600_000 };
const tokensB: TokenSet = { accessToken: 'b', refreshToken: 'r2', expiresAt: Date.now() + 600_000 };
const messages = () => useToastStore.getState().toasts.map((t) => t.message);

function setup(initial: TokenSet | null = null, overrides = {}) {
  const store = createMemoryTokenStore(initial);
  const client = createTestQueryClient();
  const fetchUser = jest.fn(async () => userInfo);
  const controller = createSessionController({
    store,
    fetchUser,
    checkConfig: () => undefined,
    ...overrides,
  });
  controller.attachQueryClient(client);
  return { store, client, fetchUser, controller };
}

beforeEach(() => {
  setActiveProfileScope(null);
  useAuthStore.getState().setGuest();
  useInteractionStore.getState().reset();
  useToastStore.getState().clear();
  useSearchHistoryStore.setState({ entries: [], entriesByScope: {} });
  useSettingsStore.getState().reset();
  clearSeen();
  clearSeenForProfile(userPid);
  clearSeenForProfile(secondPid);
  resetSeenForTest();
});

describe('bootstrap', () => {
  it('becomes guest when no tokens are stored', async () => {
    const { controller, fetchUser } = setup(null);
    const pending = controller.bootstrap();
    expect(useAuthStore.getState().status).toBe('loading');
    await pending;
    expect(useAuthStore.getState().status).toBe('guest');
    expect(fetchUser).not.toHaveBeenCalled();
  });

  it('signs in with the verified user when tokens exist', async () => {
    const { controller, client } = setup(tokens);
    await controller.bootstrap();
    expect(useAuthStore.getState()).toMatchObject({
      status: 'signedIn',
      activeProfileId: userPid,
      user: { name: 'pixelwanderer', primaryBlog: 'pixelwanderer' },
    });
    expect(client.getQueryData(userQueryKey(userPid))).toEqual(userInfo);
  });

  it('shows the signed-in UI at once from the persisted user hint', async () => {
    useAuthStore.getState().setSignedIn({ name: 'hinted', primaryBlog: 'hinted' });
    useAuthStore.setState({ status: 'guest' });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { controller } = setup(tokens, {
      fetchUser: async () => {
        await gate;
        return userInfo;
      },
    });
    const pending = controller.bootstrap();
    await new Promise((r) => setTimeout(r, 0));
    expect(useAuthStore.getState()).toMatchObject({ status: 'signedIn', user: { name: 'hinted' } });
    release();
    await pending;
    expect(useAuthStore.getState().user?.name).toBe('pixelwanderer');
  });

  it('stays signed in when verification fails offline', async () => {
    const { controller } = setup(tokens, {
      fetchUser: async () => {
        throw new TypeError('Network request failed');
      },
    });
    await controller.bootstrap();
    expect(useAuthStore.getState().status).toBe('signedIn');
  });
});

describe('signIn', () => {
  const authorize = async () => ({
    status: 'success' as const,
    code: 'the-code',
    redirectUri: OAUTH_REDIRECT_URI,
  });

  it('exchanges the code, persists tokens and loads the user', async () => {
    const exchangeCode = jest.fn(async () => tokens);
    const { controller, store, client } = setup(null, { authorize, exchangeCode });
    await controller.signIn();
    expect(exchangeCode).toHaveBeenCalledWith(
      'the-code',
      'https://0xbeef1eaf.github.io/tumblr-android/auth/callback',
    );
    await expect(store.load()).resolves.toEqual(tokens);
    expect(useAuthStore.getState()).toMatchObject({ status: 'signedIn', activeProfileId: userPid });
    expect(client.getQueryData(userQueryKey(userPid))).toEqual(userInfo);
    await expect(controller.tokens.getAccessToken()).resolves.toBe('a');
    expect(messages()).toEqual(['Signed in to Tumblr']);
  });

  it('drops guest-fetched pages (no `liked`) when signing in', async () => {
    const { controller, client } = setup(null, { authorize, exchangeCode: async () => tokens });
    for (const root of ['tagged', 'blog', 'post', 'search']) {
      client.setQueryData([root, 'x'], { root });
    }
    await controller.signIn();
    const remaining = client
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey[0]);
    expect(remaining.sort()).toEqual(['search', 'user']);
  });

  it('refetches an on-screen tag gallery as the signed-in viewer', async () => {
    const { controller, client } = setup(null, { authorize, exchangeCode: async () => tokens });
    let fetches = 0;
    const queryFn = jest.fn(async () => ({ liked: ++fetches > 1 }));
    const observer = new QueryObserver(client, { queryKey: ['tagged', 'cats'], queryFn });
    const unsubscribe = observer.subscribe(() => undefined);
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    await controller.signIn();
    await waitFor(() => expect(client.getQueryData(['tagged', 'cats'])).toEqual({ liked: true }));
    unsubscribe();
  });

  it('does nothing when the user cancels', async () => {
    const exchangeCode = jest.fn();
    const { controller, store } = setup(null, {
      authorize: async () => ({ status: 'cancelled' as const }),
      exchangeCode,
    });
    await controller.signIn();
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe('guest');
    expect(messages()).toEqual([]);
    await expect(store.load()).resolves.toBeNull();
  });

  it('runs only one flow at a time', async () => {
    const authorizeSpy = jest.fn(authorize);
    const { controller } = setup(null, {
      authorize: authorizeSpy,
      exchangeCode: async () => tokens,
    });
    await Promise.all([controller.signIn(), controller.signIn()]);
    expect(authorizeSpy).toHaveBeenCalledTimes(1);
  });

  it('refuses a forged state: no exchange, no tokens, error toast', async () => {
    const exchangeCode = jest.fn();
    const { controller, store } = setup(null, {
      authorize: async () => {
        throw new OAuthError('state_mismatch', 'mismatch');
      },
      exchangeCode,
    });
    await controller.signIn();
    expect(exchangeCode).not.toHaveBeenCalled();
    await expect(store.load()).resolves.toBeNull();
    expect(useAuthStore.getState().status).toBe('guest');
    expect(messages()).toEqual(['Sign-in failed. Please try again.']);
  });

  it('explains missing configuration', async () => {
    const { controller } = setup(null, {
      authorize,
      exchangeCode: async () => {
        throw new AuthConfigError('Sign-in is not configured: set EXPO_PUBLIC_TOKEN_EXCHANGE_URL');
      },
    });
    await controller.signIn();
    expect(messages()[0]).toMatch(/not configured/);
  });

  it('rolls back tokens if the profile cannot be loaded', async () => {
    const { controller, store } = setup(null, {
      authorize,
      exchangeCode: async () => tokens,
      fetchUser: async () => {
        throw new Error('boom');
      },
    });
    await controller.signIn();
    await expect(store.load()).resolves.toBeNull();
    expect(useAuthStore.getState().status).toBe('guest');
  });
});

describe('signOut', () => {
  it('clears tokens, session, optimistic state and viewer-specific queries', async () => {
    const { controller, store, client } = setup(tokens);
    await controller.bootstrap();
    const roots = [
      'dashboard',
      'forYou',
      'likes',
      'user',
      'following',
      'suggestedBlogs',
      'notifications',
      'tagged',
      'blog',
      'post',
      'search',
    ];
    for (const root of roots) {
      client.setQueryData([root, 'x'], { root });
    }
    useInteractionStore.getState().setLike('1', true);

    await controller.signOut();

    await expect(store.load()).resolves.toBeNull();
    expect(useAuthStore.getState()).toMatchObject({ status: 'guest', user: null });
    expect(useInteractionStore.getState().likes).toEqual({});
    const remaining = client
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey[0]);
    expect(remaining.sort()).toEqual(['search']);
    await expect(controller.tokens.getAccessToken()).resolves.toBeNull();
  });
});

describe('AuthProvider', () => {
  afterEach(() => setTokenProvider(null));

  it('installs the token provider and restores the session on mount', async () => {
    await sessionController.tokens.setTokens(tokens);
    useAuthStore.getState().setSignedIn({ name: 'pixelwanderer', primaryBlog: 'pixelwanderer' });
    useAuthStore.setState({ status: 'guest' });
    const client = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { unmount } = await render(<AuthProvider>{null}</AuthProvider>, { wrapper });
    expect(getTokenProvider()).toBe(sessionController.tokens);
    await new Promise((r) => setTimeout(r, 50));
    expect(useAuthStore.getState().status).toBe('signedIn');
    await unmount();
    expect(getTokenProvider()).not.toBe(sessionController.tokens);
    await sessionController.tokens.clearTokens();
  });
});

describe('multi-profile session lifecycle', () => {
  const authorizeOk = async () => ({
    status: 'success' as const,
    code: 'code-1',
    redirectUri: OAUTH_REDIRECT_URI,
  });

  function setupMulti(
    initialProfiles: Record<string, TokenSet> = {},
    legacy: TokenSet | null = null,
  ) {
    const profileStore = createMemoryProfileTokenStore(initialProfiles, legacy);
    const client = createTestQueryClient();
    const authorizeSpy = jest.fn(authorizeOk);
    const exchangeCode = jest.fn(async () => tokensB);
    const fetchUser = jest.fn(async (explicit?: TokenSet) =>
      explicit?.accessToken === tokensB.accessToken ? secondUserInfo : userInfo,
    );
    const controller = createSessionController({
      profileStore,
      authorize: authorizeSpy,
      exchangeCode,
      fetchUser,
      checkConfig: () => undefined,
    });
    controller.attachQueryClient(client);
    return { profileStore, client, authorizeSpy, exchangeCode, fetchUser, controller };
  }

  it('migrates legacy tokens and guest local state into the first profile on bootstrap', async () => {
    markSeen(
      [
        {
          id: '1:0',
          postId: '1',
          blogName: 'a',
          reblogKey: 'r',
          postUrl: 'https://a.tumblr.com/post/1',
          timestamp: 1,
          kind: 'image',
          variants: [
            {
              url: 'https://64.media.tumblr.com/aaaaaaaaaaaaaaaaaaaa/x.jpg',
              width: 100,
              height: 100,
            },
          ],
          aspectRatio: 1,
          tags: [],
          summary: '',
          isSensitive: false,
          indexInPost: 0,
          countInPost: 1,
        },
      ],
      1000,
    );
    useSearchHistoryStore.getState().add('tag', 'legacy-search');
    useSettingsStore.getState().setSafeMode(false);

    const { profileStore, controller } = setupMulti({}, tokens);
    await controller.bootstrap();

    expect(useAuthStore.getState().activeProfileId).toBe(userPid);
    await expect(profileStore.loadLegacy()).resolves.toBeNull();
    await expect(profileStore.load(userPid)).resolves.toEqual(tokens);
    expect(seenAt('media:aaaaaaaaaaaaaaaaaaaa')).toBe(1000);
    expect(useSearchHistoryStore.getState().entries.map((e) => e.value)).toEqual(['legacy-search']);
    expect(useSettingsStore.getState().safeMode).toBe(false);
  });

  it('adds a second profile with freshSession, keeps first profile caches, and switches profiles', async () => {
    const { profileStore, client, authorizeSpy, controller } = setupMulti({ [userPid]: tokens });
    useAuthStore
      .getState()
      .setSignedIn(
        { name: 'pixelwanderer', primaryBlog: 'pixelwanderer', primaryBlogUuid: userPid },
        userPid,
      );
    await controller.tokens.setActiveProfile(userPid);

    useSettingsStore.getState().setForYouLikesHistory(500);
    useSearchHistoryStore.getState().add('tag', 'first-profile-tag');
    client.setQueryData(dashboardQueryKey(userPid), { pages: ['dash-1'] });
    client.setQueryData(forYouQueryKey(userPid, true, 500), { pages: ['fy-1'] });
    client.setQueryData(['recs', userPid, 'profile', 500], { tags: { art: 1 } });

    await controller.addProfile();

    expect(authorizeSpy).toHaveBeenCalledWith({ freshSession: true });
    expect(useAuthStore.getState()).toMatchObject({
      status: 'signedIn',
      activeProfileId: secondPid,
      user: { name: 'seconduser', primaryBlog: 'secondblog' },
    });
    expect(useAuthStore.getState().profiles.map((p) => p.id)).toEqual([userPid, secondPid]);
    await expect(profileStore.load(userPid)).resolves.toEqual(tokens);
    await expect(profileStore.load(secondPid)).resolves.toEqual(tokensB);
    expect(messages()).toEqual(['Added secondblog']);

    // Second profile gets fresh defaults and empty search history while first caches remain.
    expect(useSettingsStore.getState().forYouLikesHistory).toBe(200);
    expect(useSearchHistoryStore.getState().entries).toEqual([]);
    expect(client.getQueryData(dashboardQueryKey(userPid))).toEqual({ pages: ['dash-1'] });
    expect(client.getQueryData(forYouQueryKey(userPid, true, 500))).toEqual({ pages: ['fy-1'] });
    expect(client.getQueryData(['recs', userPid, 'profile', 500])).toEqual({ tags: { art: 1 } });

    // Switch back offline without network calls.
    useInteractionStore.getState().setLike('99', true);
    await controller.switchProfile(userPid);
    expect(useAuthStore.getState().activeProfileId).toBe(userPid);
    expect(useInteractionStore.getState().likes).toEqual({});
    expect(useSettingsStore.getState().forYouLikesHistory).toBe(500);
    expect(useSearchHistoryStore.getState().entries.map((e) => e.value)).toEqual([
      'first-profile-tag',
    ]);
  });

  it('leaves the active profile untouched when addProfile is cancelled or fails', async () => {
    const { controller } = setupMulti({ [userPid]: tokens });
    useAuthStore
      .getState()
      .setSignedIn(
        { name: 'pixelwanderer', primaryBlog: 'pixelwanderer', primaryBlogUuid: userPid },
        userPid,
      );
    await controller.tokens.setActiveProfile(userPid);

    const cancelled = createSessionController({
      profileStore: createMemoryProfileTokenStore({ [userPid]: tokens }),
      authorize: async () => ({ status: 'cancelled' }),
      checkConfig: () => undefined,
    });
    await cancelled.tokens.setActiveProfile(userPid);
    await cancelled.addProfile();
    expect(useAuthStore.getState()).toMatchObject({ status: 'signedIn', activeProfileId: userPid });

    const failing = createSessionController({
      profileStore: createMemoryProfileTokenStore({ [userPid]: tokens }),
      authorize: authorizeOk,
      exchangeCode: async () => tokensB,
      fetchUser: async () => {
        throw new Error('network down');
      },
      checkConfig: () => undefined,
    });
    await failing.tokens.setActiveProfile(userPid);
    await failing.addProfile();
    expect(useAuthStore.getState()).toMatchObject({ status: 'signedIn', activeProfileId: userPid });
    await expect(failing.tokens.getAccessToken()).resolves.toBe(tokens.accessToken);
  });

  it('supports guest browsing while keeping saved profiles and respects guest on bootstrap', async () => {
    const { profileStore, client, fetchUser, controller } = setupMulti({ [userPid]: tokens });
    useAuthStore
      .getState()
      .setSignedIn(
        { name: 'pixelwanderer', primaryBlog: 'pixelwanderer', primaryBlogUuid: userPid },
        userPid,
      );
    await controller.tokens.setActiveProfile(userPid);
    client.setQueryData(likesQueryKey(userPid), { pages: ['p1'] });

    await controller.switchToGuest();
    expect(useAuthStore.getState()).toMatchObject({
      status: 'guest',
      activeProfileId: null,
      user: null,
    });
    expect(useAuthStore.getState().profiles).toHaveLength(1);
    await expect(controller.tokens.getAccessToken()).resolves.toBeNull();
    await expect(profileStore.load(userPid)).resolves.toEqual(tokens);
    expect(client.getQueryData(likesQueryKey(userPid))).toEqual({ pages: ['p1'] });

    // Re-bootstrapping respects guest mode without automatically signing back into userPid.
    fetchUser.mockClear();
    await controller.bootstrap();
    expect(useAuthStore.getState()).toMatchObject({ status: 'guest', activeProfileId: null });
    expect(fetchUser).not.toHaveBeenCalled();
  });

  it('signs out a single profile (inactive or active with fallback) and supports signOutAll', async () => {
    const { profileStore, client, controller } = setupMulti({
      [userPid]: tokens,
      [secondPid]: tokensB,
    });
    useAuthStore
      .getState()
      .setSignedIn(
        { name: 'pixelwanderer', primaryBlog: 'pixelwanderer', primaryBlogUuid: userPid },
        userPid,
      );
    useAuthStore
      .getState()
      .setSignedIn(
        { name: 'seconduser', primaryBlog: 'secondblog', primaryBlogUuid: secondPid },
        secondPid,
      );
    await controller.tokens.setActiveProfile(secondPid);
    for (const root of USER_SCOPED_QUERY_ROOTS) {
      client.setQueryData([root, userPid], { p: 1 });
      client.setQueryData([root, secondPid], { p: 2 });
    }
    client.setQueryData(['search', 'cats'], { ok: true });

    // Remove inactive first profile -> second remains active with its caches intact.
    await controller.signOut(userPid);
    expect(useAuthStore.getState().activeProfileId).toBe(secondPid);
    await expect(profileStore.load(userPid)).resolves.toBeNull();
    await expect(profileStore.load(secondPid)).resolves.toEqual(tokensB);
    expect(client.getQueryData(dashboardQueryKey(userPid))).toBeUndefined();
    expect(client.getQueryData(dashboardQueryKey(secondPid))).toEqual({ p: 2 });

    // Re-add first profile, then sign out active profile -> auto-switches to first.
    await profileStore.save(userPid, tokens);
    useAuthStore
      .getState()
      .setSignedIn(
        { name: 'pixelwanderer', primaryBlog: 'pixelwanderer', primaryBlogUuid: userPid },
        userPid,
      );
    await controller.tokens.setActiveProfile(userPid);
    await controller.signOut(userPid);
    expect(useAuthStore.getState().activeProfileId).toBe(secondPid);
    await expect(controller.tokens.getAccessToken()).resolves.toBe(tokensB.accessToken);

    // signOutAll wipes every remaining profile.
    await controller.signOutAll();
    expect(useAuthStore.getState()).toMatchObject({ status: 'guest', profiles: [] });
    await expect(profileStore.load(secondPid)).resolves.toBeNull();
    expect(client.getQueryData(['search', 'cats'])).toEqual({ ok: true });
  });

  it('refreshes an expired legacy access token during bootstrap and migrates the rotated token', async () => {
    const expiredLegacy: TokenSet = {
      accessToken: 'expired-legacy',
      refreshToken: 'valid-rt',
      expiresAt: Date.now() - 10_000,
    };
    const refreshedLegacy: TokenSet = {
      accessToken: 'refreshed-legacy',
      refreshToken: 'rotated-rt',
      expiresAt: Date.now() + 600_000,
    };
    const profileStore = createMemoryProfileTokenStore({}, expiredLegacy);
    const refresh = jest.fn(async () => refreshedLegacy);
    const seenAuthHeaders: (string | null)[] = [];
    const controller = createSessionController({
      profileStore,
      refresh,
      fetchUser: async () => {
        const tok = await controller.tokens.getAccessToken();
        seenAuthHeaders.push(tok);
        return userInfo;
      },
      checkConfig: () => undefined,
    });

    await controller.bootstrap();

    expect(refresh).toHaveBeenCalledWith('valid-rt');
    expect(seenAuthHeaders).toEqual(['refreshed-legacy']);
    expect(useAuthStore.getState()).toMatchObject({ status: 'signedIn', activeProfileId: userPid });
    await expect(profileStore.loadLegacy()).resolves.toBeNull();
    await expect(profileStore.load(userPid)).resolves.toEqual(refreshedLegacy);
  });

  it('removes a broken saved profile with one error toast when switchProfile finds missing tokens', async () => {
    const profileStore = createMemoryProfileTokenStore({ [userPid]: tokens });
    const controller = createSessionController({
      profileStore,
      checkConfig: () => undefined,
    });
    useAuthStore
      .getState()
      .setSignedIn(
        { name: 'seconduser', primaryBlog: 'secondblog', primaryBlogUuid: secondPid },
        secondPid,
      );
    useAuthStore
      .getState()
      .setSignedIn(
        { name: 'pixelwanderer', primaryBlog: 'pixelwanderer', primaryBlogUuid: userPid },
        userPid,
      );
    await controller.tokens.setActiveProfile(userPid);
    useViewerStore.setState({ returnTo: { source: 's', itemId: 'i' } });

    await controller.switchProfile(secondPid);

    expect(useAuthStore.getState().activeProfileId).toBe(userPid);
    expect(useAuthStore.getState().profiles.map((p) => p.id)).toEqual([userPid]);
    expect(messages()).toEqual(['Session for secondblog is missing — please sign in again']);

    // Switching to guest clears pending viewer return.
    await controller.switchToGuest();
    expect(useViewerStore.getState().returnTo).toBeNull();
  });
});
