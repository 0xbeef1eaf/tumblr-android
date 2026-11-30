import { renderHook, waitFor } from '@testing-library/react-native';
import { http, HttpResponse } from 'msw';

import { setTokenProvider } from '@/api/client';
import { API, fixtures, server } from '@/test/msw';

import { createWrapper, makeTestItem, resetAuthState, signInForTest } from './auth.testutil';
import { useBookmarksStore } from './bookmarksStore';
import { DASHBOARD_OFFSET_CAP, dashboardNextCursor, useDashboard } from './useDashboard';
import { forYouNextCursor, useForYou } from './useForYou';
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

  /** `count` posts with descending ids starting at `top`. */
  const ids = (top: number, count = 10) => Array.from({ length: count }, (_, j) => String(top - j));

  it('switches to since_id = oldest post once the offset reaches the cap', () => {
    const pages = Array.from({ length: DASHBOARD_OFFSET_CAP / 10 }, (_, i) =>
      page(ids(99_999_999_999 - i * 10), { offset: String((i + 1) * 10) }),
    );
    const oldest = String(99_999_999_999 - DASHBOARD_OFFSET_CAP + 1);
    expect(dashboardNextCursor(pages.at(-1)!, pages, 'offset=240')).toBe(`since_id=${oldest}`);
  });

  it('keeps paging by since_id while it brings older posts', () => {
    const pages = [page(ids(1000)), page(ids(990))];
    expect(dashboardNextCursor(pages[1]!, pages, 'since_id=991')).toBe('since_id=981');
  });

  it('falls back to before_id when since_id brings nothing older', () => {
    // since_id answered with the newest posts (the top of the dashboard) again.
    const pages = [page(ids(1000)), page(ids(1000))];
    expect(dashboardNextCursor(pages[1]!, pages, 'since_id=991')).toBe('before_id=991');
    // ...or with an empty page.
    const empty = [page(ids(1000)), page([])];
    expect(dashboardNextCursor(empty[1]!, empty, 'since_id=991')).toBe('before_id=991');
  });

  it('keeps paging by before_id while it works and stops when it does not', () => {
    const pages = [page(ids(1000)), page(ids(990))];
    expect(dashboardNextCursor(pages[1]!, pages, 'before_id=991')).toBe('before_id=981');
    const stuck = [page(ids(1000)), page(ids(1000))];
    expect(dashboardNextCursor(stuck[1]!, stuck, 'before_id=991')).toBeUndefined();
  });

  it('compares ids by length first (no precision loss)', () => {
    const pages = [page(['900', '1000000000000000001', '99'], { offset: '300' })];
    expect(dashboardNextCursor(pages[0]!, pages, 'offset=280')).toBe('since_id=99');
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
