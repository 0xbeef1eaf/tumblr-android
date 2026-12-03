import { http, HttpResponse } from 'msw';

import { API, fixtures, server } from '@/test/msw';

const ok = (response: unknown) => HttpResponse.json({ meta: { status: 200, msg: 'OK' }, response });

/** The fixture's first NPF image post, re-identified (`liked: false`, no trail). */
export function imagePost(id: string, blog: string, extra: Record<string, unknown> = {}) {
  const base = fixtures.blogPosts.response.posts[0]!;
  return {
    ...base,
    id: Number(id) || 1,
    id_string: id,
    blog_name: blog,
    blog: { ...base.blog, name: blog },
    post_url: `https://${blog}.tumblr.com/post/${id}`,
    liked: false,
    trail: [],
    ...extra,
  };
}

/**
 * A user who liked one post by `stranger` (a blog they do not follow) tagged `film`, follows
 * only `friend`, and whose Dashboard is empty. Every blog serves two image posts by itself;
 * the tag search serves one post by `tagfinds`.
 */
export function serveLocalPicks() {
  server.use(
    http.get(`${API}/v2/user/likes`, () =>
      ok({
        liked_posts: [{ ...imagePost('100', 'stranger', { tags: ['film'] }), liked: true }],
        liked_count: 1,
      }),
    ),
    http.get(`${API}/v2/user/following`, () => ok({ blogs: [{ name: 'friend' }], total_blogs: 1 })),
    http.get(`${API}/v2/user/dashboard`, () => ok({ posts: [] })),
    http.get(`${API}/v2/blog/:blog/posts`, ({ params }) => {
      const blog = String(params.blog);
      return ok({
        posts: [imagePost(`${blog}-1`, blog), imagePost(`${blog}-2`, blog, { tags: ['film'] })],
      });
    }),
    http.get(`${API}/v2/timeline/search`, () =>
      ok({ timeline: { elements: [imagePost('900', 'tagfinds', { tags: ['film'] })] } }),
    ),
  );
}
