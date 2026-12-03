import { PostSchema, type Post } from '@/api/schemas/post';

import {
  blogKey,
  buildProfile,
  HALF_LIFE_DAYS,
  interleave,
  rankCandidateBlogs,
  rankPosts,
  rootPostId,
  scorePost,
  tagKey,
  topTags,
  trailBlogs,
  type InterestProfile,
} from './recommend';

const NOW = 1_800_000_000;
const DAY = 86_400;

interface PostInit {
  id: string;
  blog: string;
  tags?: string[];
  notes?: number;
  ageDays?: number;
  liked?: boolean;
  /** Trail blog names, root first; the root post id is `root-<id>` unless `rootId` is set. */
  trail?: string[];
  rootId?: string;
}

function post({
  id,
  blog,
  tags = [],
  notes = 0,
  ageDays = 0,
  liked,
  trail = [],
  rootId,
}: PostInit): Post {
  return PostSchema.parse({
    type: 'blocks',
    id_string: id,
    blog_name: blog,
    reblog_key: 'k',
    post_url: `https://${blog}.tumblr.com/post/${id}`,
    timestamp: NOW - ageDays * DAY,
    tags,
    note_count: notes,
    liked,
    content: [],
    layout: [],
    trail: trail.map((name, i) => ({
      blog: { name },
      post: { id: i === 0 ? (rootId ?? `root-${id}`) : `${id}-${i}` },
      content: [],
      layout: [],
    })),
  });
}

const profile = (p: Partial<InterestProfile> = {}): InterestProfile => ({
  tags: {},
  blogs: {},
  exclude: [],
  ...p,
});

describe('keys', () => {
  it('normalises blog names and tags', () => {
    expect(blogKey(' Foo.tumblr.com ')).toBe('foo');
    expect(tagKey('  #Film Photography ')).toBe('film photography');
    expect(tagKey('#')).toBe('');
  });
});

describe('trailBlogs / rootPostId', () => {
  it('reads the NPF trail, root first', () => {
    const p = post({ id: '1', blog: 'me', trail: ['op', 'mid'] });
    expect(trailBlogs(p)).toEqual(['op', 'mid']);
    expect(rootPostId(p)).toBe('root-1');
  });

  it('falls back to reblogged_root_name and the post id', () => {
    const p = PostSchema.parse({
      type: 'photo',
      id_string: '9',
      blog_name: 'x',
      reblogged_root_name: 'origin',
      photos: [],
    });
    expect(trailBlogs(p)).toEqual(['origin']);
    expect(rootPostId(p)).toBe('9');
  });
});

describe('buildProfile', () => {
  const likes = [
    post({ id: '1', blog: 'alice', tags: ['Film', 'film', 'grain'], trail: ['bob', 'carol'] }),
    post({ id: '2', blog: 'alice', tags: ['film'] }),
    post({ id: '3', blog: 'followed', tags: ['grain'] }),
  ];
  const dashboard = [post({ id: '4', blog: 'followed', trail: ['dave', 'dave'] })];
  const result = buildProfile({ likes, dashboard, followed: ['Followed'], own: ['me'] });

  it('weights tags by liked posts, once per post, normalised to the top tag', () => {
    expect(result.tags).toEqual({ film: 1, grain: 1 });
  });

  it('weights blogs by how they were seen and leaves out followed and own blogs', () => {
    // alice: 2 liked posts × 3; bob: trail root × 3; carol: trail × 1; dave: dashboard trail × 1.
    expect(result.blogs).toEqual({ alice: 1, bob: 0.5, carol: 1 / 6, dave: 1 / 6 });
    expect(result.exclude.sort()).toEqual(['followed', 'me']);
  });

  it('ranks candidate blogs and tags strongest first, ties by name', () => {
    expect(rankCandidateBlogs(result)).toEqual(['alice', 'bob', 'carol', 'dave']);
    expect(topTags(result, 1)).toEqual(['film']);
  });

  it('is empty without likes or dashboard', () => {
    expect(buildProfile({ likes: [], dashboard: [], followed: [], own: [] })).toEqual({
      tags: {},
      blogs: {},
      exclude: [],
    });
  });
});

describe('scorePost', () => {
  const p = profile({ tags: { film: 1, grain: 0.5 }, blogs: { alice: 1, bob: 0.5 } });

  it('adds tag, blog and popularity scores', () => {
    const s = scorePost(post({ id: '1', blog: 'alice', tags: ['film'], notes: 9 }), p, NOW);
    expect(s).toBeCloseTo(3 * 1 + 2 * 1 + 1 / 5);
  });

  it('uses the better of author and original poster', () => {
    const s = scorePost(post({ id: '1', blog: 'nobody', trail: ['bob'] }), p, NOW);
    expect(s).toBeCloseTo(2 * 0.5);
  });

  it('caps the tag score at 2', () => {
    const tagged = profile({ tags: { a: 1, b: 1, c: 1 } });
    expect(scorePost(post({ id: '1', blog: 'x', tags: ['a', 'b', 'c'] }), tagged, NOW)).toBe(6);
  });

  it('halves every half-life', () => {
    const fresh = scorePost(post({ id: '1', blog: 'alice' }), p, NOW);
    const old = scorePost(post({ id: '1', blog: 'alice', ageDays: HALF_LIFE_DAYS }), p, NOW);
    expect(old).toBeCloseTo(fresh / 2);
  });
});

describe('rankPosts', () => {
  const p = profile({ tags: { film: 1 }, blogs: { alice: 1, bob: 1 }, exclude: ['followed'] });

  it('drops liked posts, excluded blogs, skipped roots and repeat reblogs of one root', () => {
    const ranked = rankPosts(
      [
        post({ id: 'liked', blog: 'alice', liked: true }),
        post({ id: 'followed', blog: 'followed', tags: ['film'] }),
        post({ id: 'skip', blog: 'alice', trail: ['x'], rootId: 'R0' }),
        post({ id: 'weak', blog: 'carol', trail: ['x'], rootId: 'R1' }),
        post({ id: 'strong', blog: 'alice', trail: ['x'], rootId: 'R1' }),
      ],
      p,
      { nowSec: NOW, skipRoots: new Set(['R0']) },
    );
    expect(ranked.map((x) => x.id_string)).toEqual(['strong']);
  });

  it('orders by score and spreads one blog’s posts out', () => {
    const ranked = rankPosts(
      [
        post({ id: 'a1', blog: 'alice', tags: ['film'] }),
        post({ id: 'a2', blog: 'alice', tags: ['film'] }),
        post({ id: 'a3', blog: 'alice', tags: ['film'] }),
        post({ id: 'b1', blog: 'bob' }),
        post({ id: 'c1', blog: 'carol' }),
      ],
      p,
      { nowSec: NOW },
    );
    // alice posts score 5, bob 2, carol 0; second alice pick: 5 × 0.6 = 3 > 2; third: 1.8 < 2.
    expect(ranked.map((x) => x.id_string)).toEqual(['a1', 'a2', 'b1', 'a3', 'c1']);
  });
});

describe('interleave', () => {
  it('spreads the extra items evenly, keeping both orders', () => {
    expect(interleave(['b1', 'b2', 'b3', 'b4'], ['e1', 'e2'])).toEqual([
      'b1',
      'e1',
      'b2',
      'b3',
      'e2',
      'b4',
    ]);
    expect(interleave(['b1'], ['e1', 'e2', 'e3'])).toEqual(['e1', 'b1', 'e2', 'e3']);
  });

  it('handles empty lists', () => {
    expect(interleave([], ['e'])).toEqual(['e']);
    expect(interleave(['b'], [])).toEqual(['b']);
    expect(interleave([], [])).toEqual([]);
  });
});
