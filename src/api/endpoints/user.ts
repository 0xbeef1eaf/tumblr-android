import { apiFetch } from '../client';
import {
  DashboardResponseSchema,
  EmptyResponseSchema,
  FollowingResponseSchema,
  ForYouResponseSchema,
  LikesResponseSchema,
  ReblogResponseSchema,
  UserInfoResponseSchema,
  type DashboardResponse,
  type FollowingResponse,
  type ForYouPage,
  type LikesResponse,
  type ReblogResponse,
  type UserInfo,
} from '../schemas/user';

import { blogPath } from './blog';

/** `GET /v2/user/info` (OAuth). Pass `bearerToken` to query a specific token without touching the active session. */
export async function getUserInfo(signal?: AbortSignal, bearerToken?: string): Promise<UserInfo> {
  const response = await apiFetch('/v2/user/info', {
    auth: 'bearer',
    bearerToken,
    schema: UserInfoResponseSchema,
    signal,
  });
  return response.user;
}

export interface OffsetPage {
  offset?: number;
  limit?: number;
  signal?: AbortSignal;
}

export interface GetDashboardParams extends OffsetPage {
  /** Posts older than this id (paging past the `offset` cap). */
  before_id?: string;
  /** Any other paging params Tumblr hands back in `_links.next.query_params`. */
  [param: string]: string | number | AbortSignal | undefined;
}

/** `GET /v2/user/dashboard?npf=true&reblog_info=true` (OAuth). */
export function getDashboard({
  limit = 20,
  signal,
  ...paging
}: GetDashboardParams = {}): Promise<DashboardResponse> {
  const extra = paging as Record<string, string | number | undefined>;
  return apiFetch('/v2/user/dashboard', {
    query: { ...extra, npf: true, reblog_info: true, limit },
    auth: 'bearer',
    schema: DashboardResponseSchema,
    signal,
  });
}

export interface GetForYouParams {
  /** Opaque cursor from the previous page's `_links.next`. */
  cursor?: string;
  limit?: number;
  signal?: AbortSignal;
}

/**
 * `GET /v2/tabs/for_you` (OAuth). Not in Tumblr's public API docs: Tumblr's own clients use
 * it, so it may answer 403/404 to third-party apps or change shape without notice.
 */
export function getForYou({
  cursor,
  limit = 20,
  signal,
}: GetForYouParams = {}): Promise<ForYouPage> {
  return apiFetch('/v2/tabs/for_you', {
    query: { limit, cursor },
    auth: 'bearer',
    schema: ForYouResponseSchema,
    signal,
  });
}

export interface GetLikesParams {
  /** Unix seconds (`liked_timestamp` of the last item). */
  before?: number;
  limit?: number;
  signal?: AbortSignal;
}

/** `GET /v2/user/likes` (OAuth). */
export function getLikes({
  before,
  limit = 20,
  signal,
}: GetLikesParams = {}): Promise<LikesResponse> {
  return apiFetch('/v2/user/likes', {
    query: { npf: true, limit, before },
    auth: 'bearer',
    schema: LikesResponseSchema,
    signal,
  });
}

/** `GET /v2/user/following` (OAuth). */
export function getFollowing({
  offset,
  limit = 20,
  signal,
}: OffsetPage = {}): Promise<FollowingResponse> {
  return apiFetch('/v2/user/following', {
    query: { limit, offset },
    auth: 'bearer',
    schema: FollowingResponseSchema,
    signal,
  });
}

export interface LikeParams {
  id: string;
  reblog_key: string;
}

async function postAction(path: string, body: Record<string, string>): Promise<void> {
  await apiFetch(path, {
    method: 'POST',
    body,
    bodyType: 'form',
    auth: 'bearer',
    schema: EmptyResponseSchema,
  });
}

/** `POST /v2/user/like` (OAuth). */
export function like({ id, reblog_key }: LikeParams): Promise<void> {
  return postAction('/v2/user/like', { id, reblog_key });
}

/** `POST /v2/user/unlike` (OAuth). */
export function unlike({ id, reblog_key }: LikeParams): Promise<void> {
  return postAction('/v2/user/unlike', { id, reblog_key });
}

/** `POST /v2/user/follow` (OAuth). `url` is a blog URL or name (`name.tumblr.com`). */
export function follow(url: string): Promise<void> {
  return postAction('/v2/user/follow', { url });
}

/** `POST /v2/user/unfollow` (OAuth). */
export function unfollow(url: string): Promise<void> {
  return postAction('/v2/user/unfollow', { url });
}

export interface ReblogParams {
  /** The signed-in user's blog that will host the reblog. */
  blog: string;
  parentTumblelogUuid: string;
  parentPostId: string;
  reblogKey: string;
  comment?: string;
  tags?: string[];
}

/** `POST /v2/blog/{myblog}/posts` NPF reblog (OAuth) → 201. */
export function reblog({
  blog,
  parentTumblelogUuid,
  parentPostId,
  reblogKey,
  comment,
  tags,
}: ReblogParams): Promise<ReblogResponse> {
  const trimmed = comment?.trim();
  return apiFetch(`${blogPath(blog)}/posts`, {
    method: 'POST',
    bodyType: 'json',
    auth: 'bearer',
    schema: ReblogResponseSchema,
    body: {
      parent_tumblelog_uuid: parentTumblelogUuid,
      parent_post_id: parentPostId,
      reblog_key: reblogKey,
      content: trimmed ? [{ type: 'text', text: trimmed }] : [],
      ...(tags && tags.length > 0 ? { tags: tags.join(',') } : {}),
    },
  });
}
