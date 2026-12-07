import { act, renderHook, waitFor } from '@testing-library/react-native';
import { http, HttpResponse } from 'msw';

import { setTokenProvider } from '@/api/client';
import { useHideSeen } from '@/features/gallery';
import { MINUTE } from '@/lib/queryClient';
import { API, fixtures, server } from '@/test/msw';

import { createWrapper, makeTestItem, resetAuthState, signInForTest } from './auth.testutil';
import { useAuthStore } from './authStore';
import { useBookmarksStore } from './bookmarksStore';
import { DASHBOARD_OFFSET_CAP, dashboardNextCursor, useDashboard } from './useDashboard';
import { isFeedStale, markFeedVisit, useFeedRefresh } from './useFeedRefresh';
import { FOR_YOU_RESET_AFTER, forYouNextCursor, useForYou } from './useForYou';
import { useLikes } from './useLikes';

beforeEach(() => resetAuthState());
afterEach(() => {
  server.events.removeAllListeners();
  setTokenProvider(null);
});

const okBody = (response: unknown) =>
  HttpResponse.json({ meta: { status: 200, msg: 'OK' }, response });

/** The fixture page once, then `next` for every later request (auto-advance fetches it). */
function fixtureThen(path: string, fixture: object, next: unknown) {
  server.use(http.get(`${API}${path}`, () => okBody(next)));
  server.use(http.get(`${API}${path}`, () => HttpResponse.json(fixture), { once: true }));
}

function recordQueries(path: string) {
  const queries: Record<string, string>[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname === path) queries.push(Object.fromEntries(url.searchParams));
  });
  return queries;
}

describe('useDashboard', () => {
  it('is disabled for guests', async () => {
    const { result } = await renderHook(() => useDashboard(), { wrapper: createWrapper() });
    expect(result.current.items).toEqual([]);
    expect(result.current.isLoading).toBe(false);
  });

  it('loads gallery items and pages by the offset in _links.next', async () => {
    signInForTest();
    fixtureThen('/v2/user/dashboard', fixtures.dashboard, { posts: [] });
    const queries = recordQueries('/v2/user/dashboard');
    const { result } = await renderHook(() => useDashboard(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.items.length).toBeGreaterThan(0));
    expect(queries[0]).toMatchObject({ npf: 'true', limit: '20' });
    expect(queries[0]?.offset).toBeUndefined();

    // The fixture page is too short to fill the grid, so the next page loads by itself,
    // at the offset Tumblr's `_links.next` gives (it counts posts we drop, too).
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(queries[1]).toMatchObject({ offset: '20', npf: 'true', limit: '20' });
    expect(queries).toHaveLength(2);
  });
});

describe('dashboardNextCursor', () => {
  const post = (id: string) => ({ id_string: id }) as never;
  const page = (ids: string[], next?: Record<string, string>) =>
    ({
      posts: ids.map(post),
      _links: next ? { next: { href: '/v2/user/dashboard', query_params: next } } : undefined,
    }) as never;

  it('stops on an empty page', () => {
    expect(dashboardNextCursor(page([]), [page([])])).toBeUndefined();
  });

  it('counts posts seen when Tumblr sends no link', () => {
    const p = page(['3', '2']);
    expect(dashboardNextCursor(p, [p])).toBe('offset=2');
  });

  it('follows _links.next, ignoring the params it always sends', () => {
    const p = page(['3'], { npf: 'true', reblog_info: 'true', limit: '20', offset: '20' });
    expect(dashboardNextCursor(p, [p])).toBe('offset=20');
  });

  it('keeps an opaque cursor from Tumblr even past the offset cap', () => {
    const pages = Array.from({ length: 13 }, (_, i) =>
      page(
        Array.from({ length: 20 }, (_, j) => String(10_000 - i * 20 - j)),
        { cursor: 'abc' },
      ),
    );
    expect(dashboardNextCursor(pages[12]!, pages)).toBe('cursor=abc');
  });

  it('switches to before_id = oldest post once the offset reaches the cap', () => {
    const pages = Array.from({ length: DASHBOARD_OFFSET_CAP / 10 }, (_, i) =>
      page(
        Array.from({ length: 10 }, (_, j) => String(99_999_999_999 - i * 10 - j)),
        { offset: String((i + 1) * 10) },
      ),
    );
    const last = pages.at(-1)!;
    expect(dashboardNextCursor(last, pages)).toBe(
      `before_id=${99_999_999_999 - DASHBOARD_OFFSET_CAP + 1}`,
    );
  });

  it('compares ids by length first (no precision loss)', () => {
    const pages = [page(['900', '1000000000000000001', '99'], { offset: '300' })];
    expect(dashboardNextCursor(pages[0]!, pages)).toBe('before_id=99');
  });
});

describe('useLikes', () => {
  it('returns local bookmarks for guests', async () => {
    useBookmarksStore.getState().toggle(makeTestItem());
    const { result } = await renderHook(() => useLikes(), { wrapper: createWrapper() });
    expect(result.current.items.map((i) => i.id)).toEqual(['742388497658807856:0']);
    expect(result.current.hasNextPage).toBe(false);
    expect(result.current.isLoading).toBe(false);
  });

  it('loads likes marked as liked and pages with before = last liked_timestamp', async () => {
    signInForTest();
    fixtureThen('/v2/user/likes', fixtures.likes, { liked_posts: [], liked_count: 2 });
    const queries = recordQueries('/v2/user/likes');
    const { result } = await renderHook(() => useLikes(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.items.length).toBeGreaterThan(0));
    expect(result.current.items.every((i) => i.liked)).toBe(true);
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    const last = fixtures.likes.response.liked_posts.at(-1)?.liked_timestamp;
    expect(queries[1]?.before).toBe(String(last));
  });

  it('ignores bookmarks when signed in', async () => {
    signInForTest();
    useBookmarksStore.getState().toggle(makeTestItem({ id: 'x:0', postId: 'x' }));
    const { result } = await renderHook(() => useLikes(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.items.length).toBeGreaterThan(0));
    expect(result.current.items.some((i) => i.id === 'x:0')).toBe(false);
  });
});

describe('useForYou', () => {
  it('is disabled for guests', async () => {
    const queries = recordQueries('/v2/tabs/for_you');
    const { result } = await renderHook(() => useForYou(), { wrapper: createWrapper() });
    expect(result.current.items).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(queries).toHaveLength(0);
  });

  it('loads posts and pages with the cursor from _links.next', async () => {
    signInForTest();
    fixtureThen('/v2/tabs/for_you', fixtures.forYou, { timeline: {} });
    const queries = recordQueries('/v2/tabs/for_you');
    const { result } = await renderHook(() => useForYou(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.items.length).toBeGreaterThan(0));
    expect(queries[0]?.cursor).toBeUndefined();
    expect(queries[0]?.limit).toBe('40');
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    const cursor = fixtures.forYou.response.timeline._links.next.query_params.cursor;
    expect(queries[1]?.cursor).toBe(cursor);
  });

  it('keeps paging through a page of only non-post elements that has a cursor', async () => {
    signInForTest();
    const timeline = (elements: unknown[], cursor?: string) => ({
      timeline: {
        elements,
        ...(cursor ? { _links: { next: { href: `/v2/tabs/for_you?cursor=${cursor}` } } } : {}),
      },
    });
    const post = fixtures.forYou.response.timeline.elements.find(
      (e) => !('object_type' in e) || e.object_type === 'post',
    );
    server.use(
      http.get(`${API}/v2/tabs/for_you`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        if (cursor === null) return okBody(timeline([{ object_type: 'blog_carousel' }], 'c2'));
        if (cursor === 'c2') return okBody(timeline([post], 'c3'));
        return okBody(timeline([]));
      }),
    );
    const queries = recordQueries('/v2/tabs/for_you');
    const { result } = await renderHook(() => useForYou(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.items.length).toBeGreaterThan(0));
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(queries.map((q) => q.cursor)).toEqual([undefined, 'c2', 'c3']);
  });
});

describe('forYouNextCursor', () => {
  it('pages on while there is a cursor, even with zero posts', () => {
    expect(forYouNextCursor({ posts: [], elementCount: 3, nextCursor: 'c' })).toBe('c');
    expect(forYouNextCursor({ posts: [], elementCount: 0, nextCursor: 'c' })).toBeUndefined();
    expect(forYouNextCursor({ posts: [], elementCount: 3 })).toBeUndefined();
  });
});

describe('For You full refresh on visit', () => {
  function useForYouTab() {
    const hideSeen = useHideSeen(false);
    const feed = useForYou();
    const { refreshCount } = useFeedRefresh('forYou', feed, hideSeen, {
      resetAfter: FOR_YOU_RESET_AFTER,
    });
    return { feed, refreshCount };
  }

  async function loadedTab() {
    signInForTest();
    server.use(http.get(`${API}/v2/tabs/for_you`, () => HttpResponse.json(fixtures.forYou)));
    const queries = recordQueries('/v2/tabs/for_you');
    const rendered = await renderHook(() => useForYouTab(), { wrapper: createWrapper() });
    await waitFor(() => expect(rendered.result.current.feed.items.length).toBeGreaterThan(0));
    await waitFor(() => expect(rendered.result.current.feed.isFetchingNextPage).toBe(false));
    return { ...rendered, queries };
  }

  afterEach(() => jest.restoreAllMocks());

  it('does not refetch or reset a feed refreshed less than 15 minutes ago', async () => {
    const { result, queries } = await loadedTab();
    const requests = queries.length;
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + FOR_YOU_RESET_AFTER - MINUTE);
    await act(() => markFeedVisit('forYou'));
    expect(queries).toHaveLength(requests);
    expect(result.current.refreshCount).toBe(0);
    expect(result.current.feed.items.length).toBeGreaterThan(0);
  });

  it('drops the old posts and starts over from page one when older than 15 minutes', async () => {
    const { result, queries } = await loadedTab();
    const before = queries.length;
    const firstFetch = result.current.feed.refreshedAt ?? 0;
    jest.spyOn(Date, 'now').mockReturnValue(firstFetch + FOR_YOU_RESET_AFTER + 1);
    await act(() => markFeedVisit('forYou'));
    await waitFor(() => expect(queries.length).toBeGreaterThan(before));
    expect(queries[before]?.cursor).toBeUndefined();
    await waitFor(() => expect(result.current.feed.items.length).toBeGreaterThan(0));
    expect(result.current.feed.refreshedAt).toBe(firstFetch + FOR_YOU_RESET_AFTER + 1);
  });
});

describe('isFeedStale', () => {
  it('is stale only when loaded and older than the max age', () => {
    expect(isFeedStale(undefined, 10, 100)).toBe(false);
    expect(isFeedStale(90, 10, 100)).toBe(false);
    expect(isFeedStale(89, 10, 100)).toBe(true);
    expect(isFeedStale(0, 10, 100)).toBe(true);
  });
});

describe('multi-profile feed isolation', () => {
  it('keeps dashboard, For You, and likes cached separately per profile without cross-leakage', async () => {
    const client = createWrapper();
    let currentToken = 'tok-a';
    setTokenProvider({
      getAccessToken: async () => currentToken,
      refresh: async () => null,
      onAuthFailure: () => undefined,
    });
    const postFor = (id: string, blog: string) => ({
      type: 'blocks',
      id_string: id,
      blog_name: blog,
      blog: { name: blog, uuid: `t:${blog}`, is_adult: false },
      reblog_key: 'rk',
      post_url: `https://${blog}.tumblr.com/post/${id}`,
      timestamp: 1_761_908_400,
      tags: [],
      summary: '',
      content: [
        {
          type: 'image',
          media: [
            { url: `https://64.media.tumblr.com/${id}/s640x960/img.jpg`, width: 640, height: 640 },
          ],
        },
      ],
      layout: [],
      trail: [],
    });

    server.use(
      http.get(`${API}/v2/user/dashboard`, ({ request }) => {
        const isA = request.headers.get('authorization') === 'Bearer tok-a';
        return okBody({ posts: [postFor(isA ? '1001' : '2001', isA ? 'blog-a' : 'blog-b')] });
      }),
      http.get(`${API}/v2/tabs/for_you`, ({ request }) => {
        const isA = request.headers.get('authorization') === 'Bearer tok-a';
        return okBody({
          timeline: {
            elements: [postFor(isA ? '1002' : '2002', isA ? 'rec-a' : 'rec-b')],
          },
        });
      }),
      http.get(`${API}/v2/user/likes`, ({ request }) => {
        const isA = request.headers.get('authorization') === 'Bearer tok-a';
        return okBody({
          liked_posts: [
            { ...postFor(isA ? '1003' : '2003', isA ? 'like-a' : 'like-b'), liked_timestamp: 1 },
          ],
          liked_count: 1,
        });
      }),
    );

    useAuthStore
      .getState()
      .setSignedIn({ name: 'alice', primaryBlog: 'alice', primaryBlogUuid: 't:alice' }, 't:alice');
    const dash = await renderHook(() => useDashboard(), { wrapper: client });
    const fy = await renderHook(() => useForYou(), { wrapper: client });
    const likes = await renderHook(() => useLikes(), { wrapper: client });

    await waitFor(() => expect(dash.result.current.items.map((i) => i.postId)).toEqual(['1001']));
    await waitFor(() => expect(fy.result.current.items.map((i) => i.postId)).toEqual(['1002']));
    await waitFor(() => expect(likes.result.current.items.map((i) => i.postId)).toEqual(['1003']));

    // Switch to Profile B.
    currentToken = 'tok-b';
    await act(async () => {
      useAuthStore
        .getState()
        .setSignedIn({ name: 'bob', primaryBlog: 'bob', primaryBlogUuid: 't:bob' }, 't:bob');
    });

    await waitFor(() => expect(dash.result.current.items.map((i) => i.postId)).toEqual(['2001']));
    await waitFor(() => expect(fy.result.current.items.map((i) => i.postId)).toEqual(['2002']));
    await waitFor(() => expect(likes.result.current.items.map((i) => i.postId)).toEqual(['2003']));

    // Switch back to Profile A -> cached Profile A items return without refetching Profile B data.
    currentToken = 'tok-a';
    await act(async () => {
      useAuthStore.getState().selectProfile('t:alice');
    });
    expect(dash.result.current.items.map((i) => i.postId)).toEqual(['1001']);
    expect(fy.result.current.items.map((i) => i.postId)).toEqual(['1002']);
    expect(likes.result.current.items.map((i) => i.postId)).toEqual(['1003']);
  });
});
