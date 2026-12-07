import type { InfiniteData, QueryClient } from '@tanstack/react-query';

import { getBlogPosts } from '@/api/endpoints/blog';
import { searchPosts } from '@/api/endpoints/search';
import { getDashboard, getFollowing, getLikes } from '@/api/endpoints/user';
import type { Post } from '@/api/schemas/post';
import type { DashboardResponse, UserInfo } from '@/api/schemas/user';
import { normalizePost } from '@/domain/galleryItem';
import {
  buildProfile,
  rankCandidateBlogs,
  rankPosts,
  rootPostId,
  topTags,
  type InterestProfile,
} from '@/domain/recommend';
import type { GalleryPage } from '@/features/gallery';
import { mapWithConcurrency } from '@/lib/concurrency';
import { createLogger } from '@/lib/log';
import { HOUR } from '@/lib/queryClient';

import { dashboardQueryKey, userQueryKey } from './queryKeys';

/**
 * Fetching side of the For You local picks (ARCHITECTURE §4.1); ranking is in
 * `domain/recommend.ts`. Everything goes through the query cache under the memory-only
 * `recs` root, keyed by user, so a scroll or a remount re-reads instead of refetching.
 *
 * Budget (ARCHITECTURE §6): the profile costs `likesHistory / 20` like pages + ≤ 6 calls per
 * 6 h (following, one Dashboard page unless cached); each round ≤ `BLOGS_PER_ROUND` blog
 * pages + 1 tag search, cached 6 h. A For You page reads at most `MAX_ROUNDS_PER_PAGE` new
 * rounds.
 */

const logger = createLogger('localPicks');

const PAGE_SIZE = 20;
/** Recent likes read for the profile when the user does not say (Settings → Likes to learn from). */
export const DEFAULT_LIKES_HISTORY = 200;
/** Followed blogs read to exclude them (pages of 20). */
export const FOLLOWING_PAGES = 5;
/** Candidate blogs whose latest posts one round reads. */
export const BLOGS_PER_ROUND = 4;
/** Rounds per profile: past this the local picks end until the profile is rebuilt. */
export const MAX_ROUNDS = 10;
/** Blog pages in flight at once: no bursts. */
export const BLOG_CONCURRENCY = 3;
/** Local picks mixed into one For You page. */
export const LOCAL_PER_PAGE = 10;
/** New rounds one For You page may fetch (bounds the calls a single scroll can trigger). */
export const MAX_ROUNDS_PER_PAGE = 2;
export const RECS_STALE_MS = 6 * HOUR;

/** Keyed by the like history too: a deeper history is a different profile, so new rounds. */
export const recsProfileKey = (user: string, likes = DEFAULT_LIKES_HISTORY) =>
  ['recs', user, 'profile', likes] as const;
export const recsRoundKey = (user: string, round: number, likes = DEFAULT_LIKES_HISTORY) =>
  ['recs', user, 'round', likes, round] as const;

export interface LocalPicksUser {
  profileId?: string;
  name: string;
  primaryBlog?: string;
  /** How many of the most recent likes the profile reads (default `DEFAULT_LIKES_HISTORY`). */
  likesHistory?: number;
}

/** Where the next local picks start: post `offset` within ranked round `round`. */
export interface LocalCursor {
  round: number;
  offset: number;
}

/** The `limit` most recent likes, newest first, paged by `before` (works past offset 1000). */
async function readLikes(limit: number, signal?: AbortSignal): Promise<Post[]> {
  const posts: Post[] = [];
  let before: number | undefined;
  while (posts.length < limit) {
    const response = await getLikes({ before, limit: PAGE_SIZE, signal });
    posts.push(...response.liked_posts);
    const last = response.liked_posts.at(-1)?.liked_timestamp;
    if (response.liked_posts.length < PAGE_SIZE || last === undefined) break;
    before = last;
  }
  return posts.slice(0, limit);
}

async function readFollowed(signal?: AbortSignal): Promise<string[]> {
  const names: string[] = [];
  let offset = 0;
  for (let page = 0; page < FOLLOWING_PAGES; page++) {
    const response = await getFollowing({ offset, limit: PAGE_SIZE, signal });
    names.push(...response.blogs.map((b) => b.name));
    offset += response.blogs.length;
    if (response.blogs.length === 0 || offset >= response.total_blogs) break;
  }
  return names;
}

/** Dashboard posts already loaded by the Dashboard tab, else one fresh page. */
async function readDashboard(
  client: QueryClient,
  profileKey: string,
  signal?: AbortSignal,
): Promise<Post[]> {
  const cached =
    client.getQueryData<InfiniteData<GalleryPage<DashboardResponse>>>(
      dashboardQueryKey(profileKey),
    ) ?? client.getQueryData<InfiniteData<GalleryPage<DashboardResponse>>>(['dashboard']);
  const posts = cached?.pages.flatMap((p) => p.page.posts) ?? [];
  if (posts.length > 0) return posts;
  return (await getDashboard({ limit: PAGE_SIZE, signal })).posts;
}

/** Settled value, or `undefined` (logged) when the source failed. */
async function attempt<T>(label: string, task: () => Promise<T>): Promise<T | undefined> {
  try {
    return await task();
  } catch (error) {
    logger.warn(`${label} failed`, error);
    return undefined;
  }
}

const likesOf = (user: LocalPicksUser): number => user.likesHistory ?? DEFAULT_LIKES_HISTORY;
const profileKeyOf = (user: LocalPicksUser): string => user.profileId ?? user.name;

/**
 * The user's interest profile (cached `RECS_STALE_MS`). One source failing leaves it partial;
 * all of them failing (offline, signed out) throws, so nothing empty is cached for 6 h.
 */
export function fetchProfile(client: QueryClient, user: LocalPicksUser): Promise<InterestProfile> {
  const profileKey = profileKeyOf(user);
  return client.fetchQuery({
    queryKey: recsProfileKey(profileKey, likesOf(user)),
    staleTime: RECS_STALE_MS,
    queryFn: async ({ signal }) => {
      const [likes, followed, dashboard] = await Promise.all([
        attempt('likes', () => readLikes(likesOf(user), signal)),
        attempt('following', () => readFollowed(signal)),
        attempt('dashboard', () => readDashboard(client, profileKey, signal)),
      ]);
      if (likes === undefined && followed === undefined && dashboard === undefined) {
        throw new Error('Could not read likes, follows or the Dashboard');
      }
      const ownInfo =
        (
          client.getQueryData<UserInfo>(userQueryKey(profileKey)) ??
          client.getQueryData<UserInfo>(['user'])
        )?.blogs.map((b) => b.name) ?? [];
      const own = [user.name, ...(user.primaryBlog ? [user.primaryBlog] : []), ...ownInfo];
      return buildProfile({
        likes: likes ?? [],
        dashboard: dashboard ?? [],
        followed: followed ?? [],
        own,
      });
    },
  });
}

/** Rounds a profile can fill: one per `BLOGS_PER_ROUND` candidates or per top tag. */
export function roundCount(profile: InterestProfile): number {
  const blogRounds = Math.ceil(rankCandidateBlogs(profile).length / BLOGS_PER_ROUND);
  const tagRounds = topTags(profile, MAX_ROUNDS).length;
  return Math.min(MAX_ROUNDS, Math.max(blogRounds, tagRounds));
}

const hasMedia = (post: Post): boolean => normalizePost(post).length > 0;

/**
 * Round `round`'s picks, ranked (cached `RECS_STALE_MS`): the latest posts of the next
 * `BLOGS_PER_ROUND` candidate blogs plus Tumblr's top posts for the user's round-th
 * strongest tag. Posts without media and roots an earlier round already picked are left
 * out. A failed blog or search adds nothing rather than failing the round.
 */
export function fetchRound(
  client: QueryClient,
  user: LocalPicksUser,
  profile: InterestProfile,
  round: number,
): Promise<Post[]> {
  const profileKey = profileKeyOf(user);
  return client.fetchQuery({
    queryKey: recsRoundKey(profileKey, round, likesOf(user)),
    staleTime: RECS_STALE_MS,
    queryFn: async ({ signal }) => {
      const blogs = rankCandidateBlogs(profile).slice(
        round * BLOGS_PER_ROUND,
        (round + 1) * BLOGS_PER_ROUND,
      );
      const tag = topTags(profile, MAX_ROUNDS)[round];
      const [blogPosts, tagPosts] = await Promise.all([
        mapWithConcurrency(
          blogs,
          BLOG_CONCURRENCY,
          async (name) =>
            (await attempt(`blog ${name}`, () => getBlogPosts({ name, limit: PAGE_SIZE, signal })))
              ?.posts ?? [],
        ),
        tag
          ? attempt(`tag ${tag}`, () => searchPosts({ query: tag, mode: 'top', signal }))
          : undefined,
      ]);
      const skipRoots = new Set<string>();
      for (let earlier = 0; earlier < round; earlier++) {
        for (const post of client.getQueryData<Post[]>(
          recsRoundKey(profileKey, earlier, likesOf(user)),
        ) ?? []) {
          skipRoots.add(rootPostId(post));
        }
      }
      const candidates = [...blogPosts.flat(), ...(tagPosts?.posts ?? [])].filter(hasMedia);
      return rankPosts(candidates, profile, { nowSec: Date.now() / 1000, skipRoots });
    },
  });
}

export interface LocalPicks {
  posts: Post[];
  /** Where the next page continues; `null` once every round is used up. */
  next: LocalCursor | null;
}

/**
 * Up to `count` ranked local picks from `cursor` on, reading at most `MAX_ROUNDS_PER_PAGE`
 * rounds. Throws only when the profile cannot be built; the caller keeps the cursor then.
 */
export async function takeLocalPicks(
  client: QueryClient,
  user: LocalPicksUser,
  cursor: LocalCursor,
  count = LOCAL_PER_PAGE,
): Promise<LocalPicks> {
  const profile = await fetchProfile(client, user);
  const rounds = roundCount(profile);
  const posts: Post[] = [];
  let { round, offset } = cursor;
  let fetched = 0;
  while (posts.length < count && round < rounds && fetched < MAX_ROUNDS_PER_PAGE) {
    const ranked = await fetchRound(client, user, profile, round);
    fetched += 1;
    const taken = ranked.slice(offset, offset + (count - posts.length));
    posts.push(...taken);
    offset += taken.length;
    if (offset >= ranked.length) {
      round += 1;
      offset = 0;
    }
  }
  return { posts, next: round < rounds ? { round, offset } : null };
}
