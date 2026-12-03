import { isNpfPost, type Post } from '@/api/schemas/post';

/**
 * Local "For You" recommendations (ARCHITECTURE §4.1). Tumblr keeps its Explore
 * recommendations from third-party apps, so the app ranks posts itself from what the user
 * already told Tumblr: the posts they liked and the blogs the people they follow reblog from.
 * Pure functions only; fetching lives in `features/auth/localPicks.ts`.
 */

/** Lower-cased blog name without `.tumblr.com`, for comparing names from different sources. */
export const blogKey = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/\.tumblr\.com$/, '');

/** Lower-cased tag without a leading `#` or surrounding space; `''` for an unusable tag. */
export const tagKey = (tag: string): string => tag.trim().replace(/^#+/, '').trim().toLowerCase();

export interface InterestProfile {
  /** Tag → affinity in (0, 1]; the most liked tag is 1. */
  tags: Record<string, number>;
  /** Candidate blog (`blogKey`) → affinity in (0, 1]; never a followed or own blog. */
  blogs: Record<string, number>;
  /** Followed and own blogs (`blogKey`): their posts are already on the Dashboard. */
  exclude: string[];
}

export interface ProfileInput {
  /** The user's recent likes, newest first. */
  likes: readonly Post[];
  /** Recent Dashboard posts: their reblog trails show where the user's follows find posts. */
  dashboard: readonly Post[];
  /** Blogs the user follows. */
  followed: readonly string[];
  /** The user's own blogs. */
  own: readonly string[];
}

/** How much one sighting of a blog adds to its affinity, by where it was seen. */
export const BLOG_WEIGHTS = {
  /** Author of a post the user liked. */
  likedAuthor: 3,
  /** Original poster (trail root) of a post the user liked. */
  likedRoot: 3,
  /** Anyone else in the reblog trail of a liked post. */
  likedTrail: 1,
  /** In the reblog trail of a Dashboard post: someone the user follows reblogged from them. */
  dashboardTrail: 1,
} as const;

/** Blog names in a post's reblog trail, root first (NPF only; legacy posts have no trail). */
export function trailBlogs(post: Post): string[] {
  const names: string[] = [];
  if (isNpfPost(post)) {
    for (const item of post.trail) {
      const name = item.blog?.name ?? item.broken_blog_name;
      if (name) names.push(name);
    }
  }
  if (names.length === 0 && post.reblogged_root_name) names.push(post.reblogged_root_name);
  return names;
}

/** Root post id of a reblog (shared by every reblog of it), else the post's own id. */
export function rootPostId(post: Post): string {
  if (isNpfPost(post)) {
    const root = post.trail[0]?.post?.id;
    if (root) return root;
  }
  return post.id_string;
}

function normalise(weights: Map<string, number>): Record<string, number> {
  let max = 0;
  for (const w of weights.values()) max = Math.max(max, w);
  const out: Record<string, number> = {};
  if (max <= 0) return out;
  for (const [key, w] of weights) out[key] = w / max;
  return out;
}

function add(map: Map<string, number>, key: string, weight: number) {
  if (!key) return;
  map.set(key, (map.get(key) ?? 0) + weight);
}

/** Tag and blog affinities from the user's likes and their Dashboard's reblog trails. */
export function buildProfile({ likes, dashboard, followed, own }: ProfileInput): InterestProfile {
  const exclude = new Set([...followed, ...own].map(blogKey).filter(Boolean));
  const tags = new Map<string, number>();
  const blogs = new Map<string, number>();
  const addBlog = (name: string, weight: number) => {
    const key = blogKey(name);
    if (key && !exclude.has(key)) add(blogs, key, weight);
  };

  for (const post of likes) {
    for (const tag of new Set(post.tags.map(tagKey))) add(tags, tag, 1);
    addBlog(post.blog_name, BLOG_WEIGHTS.likedAuthor);
    const trail = trailBlogs(post);
    trail.forEach((name, i) =>
      addBlog(name, i === 0 ? BLOG_WEIGHTS.likedRoot : BLOG_WEIGHTS.likedTrail),
    );
  }
  for (const post of dashboard) {
    for (const name of new Set(trailBlogs(post).map(blogKey))) {
      addBlog(name, BLOG_WEIGHTS.dashboardTrail);
    }
  }
  return { tags: normalise(tags), blogs: normalise(blogs), exclude: [...exclude] };
}

/** Candidate blogs, strongest affinity first (ties by name, so the order is stable). */
export function rankCandidateBlogs(profile: InterestProfile): string[] {
  return Object.entries(profile.blogs)
    .sort(([a, wa], [b, wb]) => wb - wa || a.localeCompare(b))
    .map(([name]) => name);
}

/** The user's strongest tags, strongest first. */
export function topTags(profile: InterestProfile, limit: number): string[] {
  return Object.entries(profile.tags)
    .sort(([a, wa], [b, wb]) => wb - wa || a.localeCompare(b))
    .slice(0, limit)
    .map(([tag]) => tag);
}

/** Score weights: matching tags count most, then a liked source blog, then popularity. */
export const SCORE_WEIGHTS = { tags: 3, blog: 2, popularity: 1 } as const;
/** A post loses half its score every this many days. */
export const HALF_LIFE_DAYS = 7;
/** Sum of tag affinities is capped so a post stuffed with tags does not win on tags alone. */
const MAX_TAG_SCORE = 2;
/** `log10(notes + 1) / 5`: 100k notes ≈ 1. */
const POPULARITY_SCALE = 5;
const DAY_S = 86_400;

/**
 * `(3·tags + 2·blog + popularity) · ½^(age / 7 days)`, where `tags` is the summed affinity of
 * the post's tags (≤ 2), `blog` the affinity of its author or original poster, and
 * `popularity` `log10(notes + 1) / 5`. Log-scaled notes keep viral posts from drowning out
 * niche ones; the half-life keeps the feed fresh without hiding a great week-old post.
 */
export function scorePost(post: Post, profile: InterestProfile, nowSec: number): number {
  let tags = 0;
  for (const tag of new Set(post.tags.map(tagKey))) tags += profile.tags[tag] ?? 0;
  tags = Math.min(tags, MAX_TAG_SCORE);
  const author = profile.blogs[blogKey(post.blog_name)] ?? 0;
  const rootName = trailBlogs(post)[0];
  const root = rootName ? (profile.blogs[blogKey(rootName)] ?? 0) : 0;
  const blog = Math.max(author, root);
  const popularity = Math.log10((post.note_count ?? 0) + 1) / POPULARITY_SCALE;
  const raw =
    SCORE_WEIGHTS.tags * tags + SCORE_WEIGHTS.blog * blog + SCORE_WEIGHTS.popularity * popularity;
  const ageDays = Math.max(0, nowSec - post.timestamp) / DAY_S;
  return raw * 0.5 ** (ageDays / HALF_LIFE_DAYS);
}

/** Each further post from the same blog has its score multiplied by this once more. */
export const SAME_BLOG_PENALTY = 0.6;

export interface RankOptions {
  nowSec: number;
  /** Root post ids to leave out (already picked elsewhere). */
  skipRoots?: ReadonlySet<string>;
}

/**
 * Ranked picks: drops posts the user already liked, posts by followed or own blogs (the
 * Dashboard has them) and repeat reblogs of one root post, then orders by `scorePost`,
 * spreading posts from one blog out (`SAME_BLOG_PENALTY` per earlier pick from it).
 */
export function rankPosts(
  posts: readonly Post[],
  profile: InterestProfile,
  { nowSec, skipRoots }: RankOptions,
): Post[] {
  const excluded = new Set(profile.exclude);
  const byRoot = new Map<string, { post: Post; score: number }>();
  for (const post of posts) {
    if (post.liked) continue;
    if (excluded.has(blogKey(post.blog_name))) continue;
    const root = rootPostId(post);
    if (skipRoots?.has(root)) continue;
    const score = scorePost(post, profile, nowSec);
    const prior = byRoot.get(root);
    if (!prior || score > prior.score) byRoot.set(root, { post, score });
  }

  const pool = [...byRoot.values()].sort(
    (a, b) => b.score - a.score || a.post.id_string.localeCompare(b.post.id_string),
  );
  const picked: Post[] = [];
  const perBlog = new Map<string, number>();
  // Greedy: each step takes the best score after the same-blog penalty. O(n²) on ≤ ~100 posts.
  while (pool.length > 0) {
    let best = 0;
    let bestScore = -Infinity;
    pool.forEach(({ post, score }, i) => {
      const n = perBlog.get(blogKey(post.blog_name)) ?? 0;
      const adjusted = score * SAME_BLOG_PENALTY ** n;
      if (adjusted > bestScore) {
        bestScore = adjusted;
        best = i;
      }
    });
    const [{ post }] = pool.splice(best, 1) as [{ post: Post; score: number }];
    const key = blogKey(post.blog_name);
    perBlog.set(key, (perBlog.get(key) ?? 0) + 1);
    picked.push(post);
  }
  return picked;
}

/**
 * Spreads `extra` evenly through `base`, keeping each list's order: with 4 base and 2 extra
 * items the result is b e b b e b. Either list may be empty.
 */
export function interleave<T>(base: readonly T[], extra: readonly T[]): T[] {
  if (extra.length === 0) return [...base];
  if (base.length === 0) return [...extra];
  const out: T[] = [];
  const total = base.length + extra.length;
  let b = 0;
  let e = 0;
  for (let i = 0; i < total; i++) {
    // Extra item e goes at slot ⌊(e + ½) · total / extra.length⌋.
    const nextExtraSlot = Math.floor(((e + 0.5) * total) / extra.length);
    if (e < extra.length && (i >= nextExtraSlot || b >= base.length)) out.push(extra[e++] as T);
    else out.push(base[b++] as T);
  }
  return out;
}
