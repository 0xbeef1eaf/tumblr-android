import { http, HttpResponse } from 'msw';

import oauthToken from '@/api/fixtures/oauth.token.json';
import type { Env } from '@/lib/env';
import { API, server } from '@/test/msw';

import {
  adaptTokenStoreToProfileStore,
  assertSignInConfigured,
  AuthConfigError,
  createMemoryProfileTokenStore,
  createMemoryTokenStore,
  exchangeCode,
  isExpiring,
  MISSING_KEY_MESSAGE,
  MISSING_SECRET_MESSAGE,
  OAUTH_REDIRECT_URI,
  OAuthError,
  parseAuthorizationResponse,
  profileTokenStoreKey,
  refreshToken,
  RELEASE_ENV_SECRET_MESSAGE,
  resolveTokenEndpoint,
  secureProfileTokenStore,
  secureStoreKeySegment,
  secureTokenStore,
  tokenSetFromResponse,
  type TokenSet,
} from './auth';
import { credentialsStore, type EffectiveCredentials } from './credentials';
import { ApiError } from './errors';

const PROXY = 'https://token-proxy.example.workers.dev/token';
const baseEnv: Env = { tumblrApiKey: 'consumer-key', appVersion: '1.0.0', isTest: true };
const proxyOnly = { consumerKey: 'consumer-key', source: 'env' } as const;
const now = () => 1_000_000;

function captureTokenRequests(url: string) {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post(url, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(oauthToken);
    }),
  );
  return bodies;
}

const userCreds = (consumerSecret?: string): EffectiveCredentials => ({
  consumerKey: 'my-key',
  consumerSecret,
  source: 'user',
});
const envCreds: EffectiveCredentials = {
  consumerKey: 'consumer-key',
  consumerSecret: 'env-secret',
  source: 'env',
};

/** Run `fn` as a release build (`__DEV__ === false`). */
async function asRelease(fn: () => Promise<void>) {
  const globals = globalThis as { __DEV__?: boolean };
  const previous = globals.__DEV__;
  globals.__DEV__ = false;
  try {
    await fn();
  } finally {
    globals.__DEV__ = previous;
  }
}

describe('exchangeCode', () => {
  it('posts to the proxy without a client secret when none is configured', async () => {
    const bodies = captureTokenRequests(PROXY);
    const tokens = await exchangeCode('the-code', OAUTH_REDIRECT_URI, {
      env: { ...baseEnv, tokenExchangeUrl: PROXY },
      credentials: { consumerKey: 'consumer-key', source: 'env' },
      now,
    });
    expect(bodies[0]).toEqual({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: 'https://0xbeef1eaf.github.io/tumblr-android/auth/callback',
      client_id: 'consumer-key',
    });
    expect(tokens).toEqual({
      accessToken: oauthToken.access_token,
      refreshToken: oauthToken.refresh_token,
      expiresAt: 1_000_000 + 2520 * 1000,
      scope: 'basic write offline_access',
    });
  });

  it('calls Tumblr directly with a user-entered secret, even in release builds', async () => {
    const direct = captureTokenRequests(`${API}/v2/oauth2/token`);
    const proxied = captureTokenRequests(PROXY);
    await asRelease(async () => {
      await exchangeCode('c', 'r', {
        env: { ...baseEnv, tokenExchangeUrl: PROXY },
        credentials: userCreds('my-secret'),
      });
    });
    expect(direct[0]).toMatchObject({ client_id: 'my-key', client_secret: 'my-secret' });
    expect(proxied).toHaveLength(0);
  });

  it('reads the effective credentials from the store by default', async () => {
    const direct = captureTokenRequests(`${API}/v2/oauth2/token`);
    await credentialsStore.save({ consumerKey: 'stored-key', consumerSecret: 'stored-secret' });
    await exchangeCode('c', 'r');
    expect(direct[0]).toMatchObject({ client_id: 'stored-key', client_secret: 'stored-secret' });
  });

  it('uses a build-time secret directly in development builds', async () => {
    const bodies = captureTokenRequests(`${API}/v2/oauth2/token`);
    await exchangeCode('c', 'r', { env: baseEnv, credentials: envCreds });
    expect(bodies[0]).toMatchObject({ client_secret: 'env-secret', client_id: 'consumer-key' });
  });

  it('ignores a build-time secret in release builds (proxy, else a config error)', async () => {
    const direct = captureTokenRequests(`${API}/v2/oauth2/token`);
    const proxied = captureTokenRequests(PROXY);
    await asRelease(async () => {
      await expect(exchangeCode('c', 'r', { env: baseEnv, credentials: envCreds })).rejects.toThrow(
        RELEASE_ENV_SECRET_MESSAGE,
      );
      await expect(
        exchangeCode('c', 'r', {
          env: { ...baseEnv, tokenExchangeUrl: PROXY },
          credentials: envCreds,
        }),
      ).resolves.toBeDefined();
    });
    expect(direct).toHaveLength(0);
    expect(proxied).toHaveLength(1);
    expect(proxied[0]).not.toHaveProperty('client_secret');
  });

  it('asks for the consumer secret when there is a key but no secret and no proxy', async () => {
    const attempt = exchangeCode('c', 'r', { env: baseEnv, credentials: userCreds() });
    await expect(attempt).rejects.toBeInstanceOf(AuthConfigError);
    await expect(
      exchangeCode('c', 'r', { env: baseEnv, credentials: userCreds() }),
    ).rejects.toThrow("Add your Tumblr app's consumer secret in Settings to sign in");
    expect(MISSING_SECRET_MESSAGE).toBe(
      "Add your Tumblr app's consumer secret in Settings to sign in",
    );
  });

  it('asks for key and secret when nothing is configured', async () => {
    await expect(
      exchangeCode('c', 'r', { env: baseEnv, credentials: { source: 'none' } }),
    ).rejects.toThrow(MISSING_KEY_MESSAGE);
    expect(() => assertSignInConfigured({ env: baseEnv, credentials: { source: 'none' } })).toThrow(
      AuthConfigError,
    );
    expect(() =>
      assertSignInConfigured({ env: baseEnv, credentials: userCreds('s') }),
    ).not.toThrow();
  });

  it('resolves endpoints without network access', () => {
    expect(resolveTokenEndpoint(userCreds('s'), baseEnv)).toEqual({
      url: 'https://api.tumblr.com/v2/oauth2/token',
      clientId: 'my-key',
      secret: 's',
    });
    expect(resolveTokenEndpoint(userCreds(), { ...baseEnv, tokenExchangeUrl: PROXY })).toEqual({
      url: PROXY,
      clientId: 'my-key',
    });
  });

  it('accepts an enveloped proxy response', async () => {
    server.use(
      http.post(PROXY, () =>
        HttpResponse.json({ meta: { status: 200, msg: 'OK' }, response: oauthToken }),
      ),
    );
    const tokens = await exchangeCode('c', 'r', {
      env: { ...baseEnv, tokenExchangeUrl: PROXY },
      credentials: proxyOnly,
    });
    expect(tokens.accessToken).toBe(oauthToken.access_token);
  });

  it('maps OAuth errors to ApiError', async () => {
    server.use(
      http.post(PROXY, () =>
        HttpResponse.json(
          { error: 'invalid_grant', error_description: 'code expired' },
          { status: 400 },
        ),
      ),
    );
    await expect(
      exchangeCode('c', 'r', {
        env: { ...baseEnv, tokenExchangeUrl: PROXY },
        credentials: proxyOnly,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_grant', detail: 'code expired' });
  });
});

describe('refreshToken', () => {
  const env = { ...baseEnv, tokenExchangeUrl: PROXY };

  it('sends the refresh grant and keeps the old refresh token if none is rotated', async () => {
    const bodies: Record<string, unknown>[] = [];
    server.use(
      http.post(PROXY, async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ access_token: 'new', expires_in: 2520 });
      }),
    );
    const tokens = await refreshToken('old-rt', { env, credentials: proxyOnly, now });
    expect(bodies[0]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'old-rt' });
    expect(tokens).toMatchObject({ accessToken: 'new', refreshToken: 'old-rt' });
  });

  it('rejects with a 401 ApiError when the refresh token is dead', async () => {
    server.use(
      http.post(PROXY, () => HttpResponse.json({ error: 'invalid_grant' }, { status: 401 })),
    );
    const error = await refreshToken('dead', { env, credentials: proxyOnly }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, message: 'Refresh token is no longer valid' });
  });
});

describe('token helpers', () => {
  const tokens: TokenSet = { accessToken: 'a', expiresAt: 100_000 };

  it.each([
    [0, false],
    [39_999, false],
    [40_000, true],
    [200_000, true],
  ])('isExpiring at %i → %p', (at, expected) => expect(isExpiring(tokens, at)).toBe(expected));

  it('computes expiresAt from expires_in', () => {
    expect(tokenSetFromResponse({ access_token: 'x', expires_in: 10 }, 5).expiresAt).toBe(10_005);
  });
});

describe('token stores', () => {
  it.each([
    ['memory', createMemoryTokenStore()],
    ['secure (jest memory impl)', secureTokenStore],
  ])('%s store round-trips and clears', async (_name, store) => {
    const tokens: TokenSet = { accessToken: 'a', refreshToken: 'r', expiresAt: 1 };
    await store.save(tokens);
    await expect(store.load()).resolves.toEqual(tokens);
    await store.clear();
    await expect(store.load()).resolves.toBeNull();
  });

  it('encodes profile SecureStore keys safely without collisions', () => {
    const k1 = profileTokenStoreKey('t:Px1_abc');
    const k2 = profileTokenStoreKey('t:Px1_5f_abc');
    expect(k1).toMatch(/^[a-zA-Z0-9._-]+$/);
    expect(k2).toMatch(/^[a-zA-Z0-9._-]+$/);
    expect(k1).not.toBe(k2);
    expect(secureStoreKeySegment('t:123')).toBe('t_3a_123');
  });

  it.each([
    ['memory profile store', createMemoryProfileTokenStore()],
    ['secure profile store (jest memory impl)', secureProfileTokenStore],
  ])('%s isolates tokens by profile id and handles legacy tokens', async (_name, store) => {
    const t1: TokenSet = { accessToken: 'a1', refreshToken: 'r1', expiresAt: 10 };
    const t2: TokenSet = { accessToken: 'a2', refreshToken: 'r2', expiresAt: 20 };
    const legacy: TokenSet = { accessToken: 'old', expiresAt: 5 };

    await store.save('p1', t1);
    await store.save('p2', t2);
    await store.saveLegacy(legacy);

    await expect(store.load('p1')).resolves.toEqual(t1);
    await expect(store.load('p2')).resolves.toEqual(t2);
    await expect(store.loadLegacy()).resolves.toEqual(legacy);

    await store.remove('p1');
    await expect(store.load('p1')).resolves.toBeNull();
    await expect(store.load('p2')).resolves.toEqual(t2);

    await store.clearLegacy();
    await expect(store.loadLegacy()).resolves.toBeNull();
    await store.remove('p2');
  });

  it('adapts a legacy single-slot TokenStore for profile operations', async () => {
    const legacyTokens: TokenSet = { accessToken: 'legacy', expiresAt: 1 };
    const base = createMemoryTokenStore(legacyTokens);
    const adapted = adaptTokenStoreToProfileStore(base);

    await expect(adapted.loadLegacy()).resolves.toEqual(legacyTokens);
    const next: TokenSet = { accessToken: 'p1', expiresAt: 2 };
    await adapted.save('p1', next);
    await adapted.clearLegacy();
    await expect(base.load()).resolves.toEqual(next);
    await expect(adapted.loadLegacy()).resolves.toBeNull();
    await adapted.remove('p1');
    await expect(base.load()).resolves.toBeNull();
  });
});

describe('parseAuthorizationResponse', () => {
  it('returns the code when state matches', () => {
    expect(parseAuthorizationResponse({ code: 'abc', state: 's1' }, 's1')).toBe('abc');
  });

  it.each([
    ['state_mismatch', { code: 'abc', state: 'other' }],
    ['state_mismatch', { code: 'abc' }],
    ['access_denied', { error: 'access_denied', state: 's1' }],
    ['provider_error', { error: 'server_error', error_description: 'boom', state: 's1' }],
    ['missing_code', { state: 's1' }],
  ] as const)('throws %s', (code, params) => {
    expect(() => parseAuthorizationResponse(params, 's1')).toThrow(OAuthError);
    try {
      parseAuthorizationResponse(params, 's1');
    } catch (error) {
      expect((error as OAuthError).code).toBe(code);
    }
  });
});
