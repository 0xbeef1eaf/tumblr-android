import { http, HttpResponse } from 'msw';

import { setTokenProvider } from '@/api/client';
import { API, forbidden, server } from '@/test/msw';
import { createTestQueryClient } from '@/test/render';

import { resetAuthState, signInForTest } from './auth.testutil';
import {
  fetchProfile,
  fetchRound,
  recsProfileKey,
  recsRoundKey,
  roundCount,
  takeLocalPicks,
} from './localPicks';
import { imagePost, serveLocalPicks } from './localPicks.testutil';
import {
  decodeForYouCursor,
  encodeForYouCursor,
  fetchForYouPage,
  firstForYouCursor,
  mixedNextCursor,
} from './useForYou';

const USER = { name: 'pixelwanderer', primaryBlog: 'pixelwanderer' };

beforeEach(() => {
  resetAuthState();
  signInForTest();
});
afterEach(() => {
  server.events.removeAllListeners();
  setTokenProvider(null);
});

function countRequests() {
  const paths: string[] = [];
  server.events.on('request:start', ({ request }) => paths.push(new URL(request.url).pathname));
  return paths;
}

describe('fetchProfile', () => {
  it('builds the profile from likes, follows and the Dashboard, then serves it from cache', async () => {
    serveLocalPicks();
    const client = createTestQueryClient();
    const paths = countRequests();
    const profile = await fetchProfile(client, USER);
    expect(profile.tags).toEqual({ film: 1 });
    expect(profile.blogs).toEqual({ stranger: 1 });
    expect(profile.exclude.sort()).toEqual(['friend', 'pixelwanderer']);
    const calls = paths.length;
    expect(calls).toBe(3);
    await fetchProfile(client, USER);
    expect(paths).toHaveLength(calls);
  });

  it('reads as many past likes as the like history asks, paging back by liked_timestamp', async () => {
    serveLocalPicks();
    const likesQueries: Record<string, string>[] = [];
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname === '/v2/user/likes')
        likesQueries.push(Object.fromEntries(url.searchParams));
    });
    // 20 likes per page, each older than the last; every page tags its posts by page number.
    server.use(
      http.get(`${API}/v2/user/likes`, ({ request }) => {
        const before = Number(new URL(request.url).searchParams.get('before') ?? 10_000);
        const liked_posts = Array.from({ length: 20 }, (_, i) => ({
          ...imagePost(`${before - i - 1}`, `old${before}`, { tags: [`page${before}`] }),
          liked: true,
          liked_timestamp: before - i - 1,
        }));
        return HttpResponse.json({
          meta: { status: 200, msg: 'OK' },
          response: { liked_posts, liked_count: 1000 },
        });
      }),
    );
    const client = createTestQueryClient();
    const profile = await fetchProfile(client, { ...USER, likesHistory: 50 });
    expect(likesQueries.map((q) => q.before)).toEqual([undefined, '9980', '9960']);
    // 50 likes: two full pages and half of the third.
    expect(Object.keys(profile.tags).sort()).toEqual(['page10000', 'page9960', 'page9980']);
    expect(profile.tags.page9960).toBe(0.5);
    // A different history depth is a different profile.
    expect(client.getQueryData(recsProfileKey(USER.name, 50))).toBe(profile);
    expect(client.getQueryData(recsProfileKey(USER.name))).toBeUndefined();
  });

  it('reads the Dashboard tab’s cached pages instead of fetching one', async () => {
    serveLocalPicks();
    const client = createTestQueryClient();
    client.setQueryData(['dashboard'], {
      pages: [
        {
          page: { posts: [imagePost('1', 'friend', { trail: [{ blog: { name: 'op' } }] })] },
          items: [],
        },
      ],
      pageParams: [undefined],
    });
    const paths = countRequests();
    const profile = await fetchProfile(client, USER);
    expect(paths).not.toContain('/v2/user/dashboard');
    expect(Object.keys(profile.blogs).sort()).toEqual(['op', 'stranger']);
  });

  it('keeps a partial profile when one source fails', async () => {
    serveLocalPicks();
    server.use(http.get(`${API}/v2/user/following`, () => forbidden()));
    const profile = await fetchProfile(createTestQueryClient(), USER);
    expect(profile.blogs).toEqual({ stranger: 1 });
    expect(profile.exclude).toEqual(['pixelwanderer']);
  });

  it('throws (and caches nothing) when every source fails', async () => {
    server.use(
      http.get(`${API}/v2/user/likes`, () => forbidden()),
      http.get(`${API}/v2/user/following`, () => forbidden()),
      http.get(`${API}/v2/user/dashboard`, () => forbidden()),
    );
    const client = createTestQueryClient();
    await expect(fetchProfile(client, USER)).rejects.toThrow();
    expect(client.getQueryData(recsProfileKey(USER.name))).toBeUndefined();
  });

  it('keys recommendations separately when profileId differs', async () => {
    serveLocalPicks();
    const client = createTestQueryClient();
    const profileA = await fetchProfile(client, { ...USER, profileId: 't:alice' });
    const profileB = await fetchProfile(client, {
      profileId: 't:bob',
      name: 'bob',
      primaryBlog: 'bob',
    });
    expect(client.getQueryData(recsProfileKey('t:alice'))).toBe(profileA);
    expect(client.getQueryData(recsProfileKey('t:bob'))).toBe(profileB);
    expect(profileA).not.toBe(profileB);
  });
});

describe('takeLocalPicks', () => {
  it('ranks a round of candidate-blog posts and tag results, then ends', async () => {
    serveLocalPicks();
    const client = createTestQueryClient();
    const profile = await fetchProfile(client, USER);
    expect(roundCount(profile)).toBe(1);

    const first = await takeLocalPicks(client, USER, { round: 0, offset: 0 }, 2);
    // `stranger`'s film post and the `film` search result match the tag; the untagged post
    // follows. The liked post itself is never offered.
    expect(first.posts.map((p) => p.id_string)).toEqual(['stranger-2', '900']);
    expect(first.next).toEqual({ round: 0, offset: 2 });

    const rest = await takeLocalPicks(client, USER, first.next!, 10);
    expect(rest.posts.map((p) => p.id_string)).toEqual(['stranger-1']);
    expect(rest.next).toBeNull();
  });

  it('skips roots an earlier round already picked', async () => {
    serveLocalPicks();
    // Round 1 of this profile is the search for its second tag, which finds post 900.
    const profile = { tags: { film: 1, other: 0.5 }, blogs: {}, exclude: [] };
    const fresh = await fetchRound(createTestQueryClient(), USER, profile, 1);
    expect(fresh.map((p) => p.id_string)).toEqual(['900']);

    const client = createTestQueryClient();
    client.setQueryData(recsRoundKey(USER.name, 0), [imagePost('900', 'tagfinds')]);
    expect(await fetchRound(client, USER, profile, 1)).toEqual([]);
  });
});

describe('fetchForYouPage', () => {
  const tumblrPage = (ids: string[], cursor?: string) =>
    HttpResponse.json({
      meta: { status: 200, msg: 'OK' },
      response: {
        timeline: {
          elements: ids.map((id) => imagePost(id, 'tumblrpick')),
          ...(cursor ? { _links: { next: { href: `/v2/tabs/for_you?cursor=${cursor}` } } } : {}),
        },
      },
    });

  it('spreads local picks through Tumblr’s page and tracks both cursors', async () => {
    serveLocalPicks();
    server.use(http.get(`${API}/v2/tabs/for_you`, () => tumblrPage(['1', '2', '3', '4'], 'next')));
    const page = await fetchForYouPage(firstForYouCursor(true), {
      client: createTestQueryClient(),
      user: USER,
    });
    expect(page.posts.map((p) => p.id_string)).toEqual([
      '1',
      'stranger-2',
      '2',
      '900',
      '3',
      'stranger-1',
      '4',
    ]);
    expect(page.next).toEqual({ tumblr: 'next', local: null });
    expect(mixedNextCursor(page)).toBe(encodeForYouCursor(page.next));
  });

  it('carries on with local picks alone when Tumblr refuses the feed', async () => {
    serveLocalPicks();
    server.use(http.get(`${API}/v2/tabs/for_you`, () => forbidden()));
    const page = await fetchForYouPage(firstForYouCursor(true), {
      client: createTestQueryClient(),
      user: USER,
    });
    expect(page.tumblrUnavailable).toBe(true);
    expect(page.posts.map((p) => p.id_string)).toEqual(['stranger-2', '900', 'stranger-1']);
    expect(page.next).toEqual({ tumblr: null, local: null });
    expect(mixedNextCursor(page)).toBeUndefined();
  });

  it('surfaces the refusal when local picks are off', async () => {
    server.use(http.get(`${API}/v2/tabs/for_you`, () => forbidden()));
    await expect(
      fetchForYouPage(firstForYouCursor(false), { client: createTestQueryClient(), user: USER }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('keeps the local cursor when the local picks fail, so a later page retries', async () => {
    server.use(
      http.get(`${API}/v2/tabs/for_you`, () => tumblrPage(['1'], 'next')),
      http.get(`${API}/v2/user/likes`, () => forbidden()),
      http.get(`${API}/v2/user/following`, () => forbidden()),
      http.get(`${API}/v2/user/dashboard`, () => forbidden()),
    );
    const page = await fetchForYouPage(firstForYouCursor(true), {
      client: createTestQueryClient(),
      user: USER,
    });
    expect(page.posts.map((p) => p.id_string)).toEqual(['1']);
    expect(page.next).toEqual({ tumblr: 'next', local: { round: 0, offset: 0 } });
  });
});

describe('For You cursors', () => {
  it('round-trips and falls back to the first page on junk', () => {
    const cursor = { tumblr: 'abc', local: { round: 2, offset: 3 } };
    expect(decodeForYouCursor(encodeForYouCursor(cursor), true)).toEqual(cursor);
    expect(decodeForYouCursor(undefined, false)).toEqual({ tumblr: undefined, local: null });
    expect(decodeForYouCursor('{oops', true)).toEqual(firstForYouCursor(true));
  });
});
