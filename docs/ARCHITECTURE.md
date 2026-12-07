# Tumblr Gallery — Technical Architecture

## 1. Stack (pinned by `npx expo install`, versions as of 2026-10)

| Concern | Choice | Why |
|---|---|---|
| Runtime | Expo SDK 58, React Native 0.88, React 19, TypeScript strict | Managed workflow + CNG; EAS builds; no local Android SDK required to develop |
| Routing | `expo-router` v58 | File-based, typed routes, deep links (`tumblrgallery://blog/x`) |
| Server state | `@tanstack/react-query` v5 + `@tanstack/query-async-storage-persister` | Infinite queries, cache persistence, retry/backoff |
| Client state | `zustand` v5 (persist middleware → MMKV) | Auth session, settings, search history, viewer handoff |
| Storage | `react-native-mmkv` (fast KV), `expo-secure-store` (tokens) | Tokens never land in plain storage |
| Images | `expo-image` | Disk+memory cache, placeholders, GIF, blurRadius, recyclingKey |
| Video | `expo-video` | Native player, muted autoplay |
| Lists | `@shopify/flash-list` v2 (`masonry` prop) | Recycling masonry grid |
| Gestures/anim | `react-native-gesture-handler` v3, `react-native-reanimated` v4 | Pinch-zoom viewer, swipe-to-dismiss |
| Auth | `react-native-webview` (in-app sign-in page) | OAuth2 authorization-code flow; the https callback is intercepted in the WebView (§7) |
| Network state | `expo-network` | Offline banner, react-query `onlineManager`, "Autoplay GIFs on cellular" |
| Validation | `zod` v4 | Parse API responses at the boundary; fixtures double as contract tests |
| Tests | `jest-expo`, `@testing-library/react-native`, `msw` v2 | Unit + component tests against recorded fixtures |
| Lint | `eslint-config-expo`, `prettier` | |
| CI | GitHub Actions: typecheck, lint, test, `expo export`; `build-android.yml`: prebuild + Gradle release APK (debug-signed), GitHub Release on `v*` tags | No device needed |
| Builds | EAS (`eas.json`: development, preview APK, production AAB) | |

## 2. Repository layout

```
app/                         expo-router routes (thin: compose feature screens)
  _layout.tsx                providers: QueryClient, GestureHandlerRoot, Theme, Auth bootstrap
  (tabs)/_layout.tsx         tab bar; hides Dashboard when signed out
  (tabs)/index.tsx           Explore
  (tabs)/dashboard.tsx
  (tabs)/for-you.tsx
  (tabs)/notifications.tsx
  (tabs)/likes.tsx
  (tabs)/settings.tsx
  search.tsx                 stack screen at /search (no longer a tab), pushed from Explore
  tag/[tag].tsx
  blog/[name].tsx
  post/[blog]/[id].tsx
  viewer.tsx                 presentation: 'transparentModal'
  auth/sign-in.tsx           presentation: 'modal'; Tumblr's authorize page in a WebView (§7)
src/
  api/
    client.ts                fetch wrapper: base URL, User-Agent, api_key/Bearer, 429 backoff, zod parse
    auth.ts                  OAuth2: exchange, refresh, callback validation, token store (SecureStore)
    authorize.ts             authorize URL, scopes, OAUTH_REDIRECT_URI (https callback identifier)
    credentials.ts           user's own consumer key/secret (SecureStore) + env fallback resolution
    endpoints/               one file per resource: tagged.ts, blog.ts, user.ts, posts.ts
    schemas/                 zod schemas: npf.ts, legacy.ts, blog.ts, user.ts, envelope.ts
    fixtures/                recorded JSON used by msw handlers and tests
  domain/
    galleryItem.ts           GalleryItem type + normalizePost(): NPF|legacy → GalleryItem[]
    media.ts                 pickVariant(), aspect clamp, kind detection (image/gif/video)
    text.ts                  NPF text → plain/attributed, legacy HTML → text
    recommend.ts             For You local picks: interest profile, post scoring, interleave (§4.1)
  features/
    gallery/                 MasonryGallery, GalleryTile, Skeleton, useGalleryPaging, viewerStore
    viewer/                  ViewerScreen, ZoomableImage, VideoPage, ViewerChrome
    search/                  SearchBar, Suggestions, useSearchHistory, FilterRow
    blog/                    BlogHeader, useBlogInfo, useBlogPosts, useFollow
    tag/                     useTaggedPosts
    post/                    PostDetail, NpfRenderer, useLike, useReblog
    auth/                    useSession, SignInButton, ProfileHeaderButton, ProfileSwitcherSheet, authStore, oauth (authorize), oauthFlowStore, queryKeys, SignInScreen/SignInWebView
    credentials/             useCredentialsStore, useCredentialsBootstrap, useApiKeyStatus, ConnectAppCard
    settings/                settingsStore, SettingsScreen, ProfilesSection, TumblrApiSection, CredentialsSheet
    explore/                 StarterTags, RecentChips, FollowingRow, SuggestedBlogs, useSuggestedBlogs, suggestions (ranking)
    notifications/           NotificationsScreen, NotificationRow, useNotifications, notificationText
  ui/
    theme.ts                 tokens; useTheme(); light/dark
    OfflineBanner.tsx        DESIGN §7 offline banner (root layout, above the Stack)
    primitives/              Text, Pressable, Chip, Sheet, Toast, Icon (lucide-react-native or @expo/vector-icons)
  lib/
    queryClient.ts           QueryClient + persister + useSyncOnlineManager (expo-network → onlineManager)
    network.ts               useNetworkState(): { isConnected, isCellular, isLoading } over expo-network
    profileScope.ts          Active profile scope bus for local stores (seenStore, searchHistoryStore, settingsStore)
    storage.ts               MMKV instance + zustand storage adapter
    env.ts                   optional EXPO_PUBLIC_* fallbacks: read + validation
    log.ts
    concurrency.ts           mapWithConcurrency (Explore suggestions, For You local picks)
docs/
```

Rules:
- `app/` files import from `src/features/*` only; no API calls in routes.
- `src/features/*` import `src/api`, `src/domain`, `src/ui`, `src/lib`; never each other
  except through explicitly exported hooks (keep a dependency-cruiser-friendly tree).
- `src/api` knows nothing about React.

## 3. Data flow

```
Tumblr API ──fetch──▶ api/client (auth, retry, zod) ──▶ endpoints/*.ts (typed fns)
      ▲                                                        │
      │                                                        ▼
  react-query mutations                             domain/normalizePost → GalleryItem[]
  (like, follow, reblog)                                      │
                                                              ▼
                                      useInfiniteQuery(select: flatten → dedupe by item.id)
                                                              │
                                                              ▼
                                       MasonryGallery (FlashList) ──tap──▶ viewerStore.open(items, i)
                                                                               │
                                                                               ▼
                                                                        router.push('/viewer')
```

- Query keys: `['tagged', tag]`, `['blog', name, 'posts', {tag}]`, `['blog', name, 'info']`,
  `['dashboard', profileId]`, `['forYou', profileId, ...]`, `['likes', profileId]`,
  `['user', profileId]`, `['following', profileId]`, `['post', blog, id]`,
  `['blog', name, 'following']`, `['suggestedBlogs', profileId, 'sources' | 'exclude', …]`,
  `['notifications', profileId, blog, filter]`, `['recs', profileId, 'profile', likes]`, `['recs', profileId, 'round', likes, n]` (For You local
  picks, §4.1: memory only, `staleTime` 6 h, dropped on sign-out and on a credential change).
  For You is `['forYou', profileId, 'mixed', likesHistory]` or `['forYou', profileId, 'tumblr']` (local picks on / off).
  Persisted roots: `tagged`, `blog`, `dashboard`, `forYou`, `likes`; dropped on profile sign-out (or all profiles on credential change):
  `dashboard`, `forYou`, `likes`, `user`, `following`, `suggestedBlogs`, `notifications`
  (`notifications` is never persisted, `staleTime` 1 min). `['blog', name, 'following']` is
  persisted under the `blog` root (`staleTime` 6 h) and, like every `blog` query, is dropped
  or reset on sign-in, profile switch, and sign-out (viewer-dependent roots). `suggestedBlogs` is memory only
  (`staleTime` 1 h), keyed by the signed-in profile, and dropped on sign-out and on a
  credential change.
- `staleTime` 5 min for galleries, 1 h for blog info/avatars; cache persisted to MMKV
  with `maxAge` 24 h (gallery pages only; never auth).
- Mutations are optimistic (like toggles instantly, rolls back on error) and
  invalidate `['likes', profileId]`.
- Pull-to-refresh calls `useGalleryPaging().refresh()`: it trims the cached infinite data
  to its first page (`setQueryData` → `pages`/`pageParams` sliced to 1) and refetches, so
  only page 1 is requested, the old first-page items stay visible under the spinner
  (`isRefetching`), and the list re-grows from fresh content. `refetch()` (every loaded
  page, in order) is kept for the error-state Retry buttons.

## 4. Pagination strategy per source

| Source | Endpoint | Cursor | Notes |
|---|---|---|---|
| Tag | `GET /v2/tagged?tag=&limit=20&before=` | `before` = `timestamp` of last post (featured tags: `featured_timestamp`) | Legacy format only; `filter=text` to drop HTML |
| Blog posts | `GET /v2/blog/{name}/posts?npf=true&limit=20&before=` (+`tag=`) | `before` = last post `timestamp` | Use `_links.next.query_params` when present |
| Dashboard | `GET /v2/user/dashboard?npf=true&limit=20&offset=` | `offset` | `limit` caps at 20; `reblog_info=true` for trail attribution |
| For You | `GET /v2/tabs/for_you?limit=40&cursor=` (undocumented) + local picks (§4.1) | JSON `{ tumblr, local }`: Tumblr's opaque `cursor` (`_links.next.query_params.cursor`, else parsed from `href`; `null` = done) and the local `{ round, offset }` (`null` = off or used up) | Elements filtered to `object_type: 'post'` (`elementCount` keeps the unfiltered count); a page of only non-post elements still pages on; 403/404 → local picks only, or the friendly "not offered" state when they are off |
| Likes | `GET /v2/user/likes?limit=20&before=` | `before` = `liked_timestamp` | `offset` max 1000, so prefer `before` |
| Following | `GET /v2/user/following?limit=20&offset=` | `offset` | |
| Notifications | `GET /v2/blog/{primary}/notifications?before=&types[]=` | `before` from `_links.next.query_params.before`, else parsed from `href` | `types[]` repeats, so it is put in the path (`apiFetch` query values are single); rows deduped by `id` |

Stop condition: no next cursor (an empty page — For You: zero timeline *elements* — or no
`_links.next`) or the cursor was already requested. Dedupe by item id across pages (Tumblr
pages can overlap).

Auto-advance (`useGalleryPaging`): text posts, non-post elements and duplicates make thin
pages, and a list too short to scroll never fires `onEndReached` again. So the hook keeps
fetching while `hasNextPage`, nothing is in flight, there is no error, and either the list
holds fewer than `minItems` items (default 12; gallery screens pass `columns × 8` via
`useGalleryMinItems()`) or the last page added fewer than `MIN_NEW_ITEMS` (6) new items.
At most `MAX_AUTO_PAGES` (8) automatic fetches run in a row; a page adding ≥ 6 new items
(or a refresh) resets the count. `hasNextPage` stays true after the cap, so a manual
`onEndReached` (threshold 2 screens) still loads more.

### 4.1 For You local picks

Tumblr keeps its Explore recommendations from third-party apps (API.md), so For You mixes in
posts ranked on the device (`domain/recommend.ts`, pure; `features/auth/localPicks.ts`,
fetching). Settings → Content → Local picks in For You (`forYouLocalPicks`, default on).

1. **Interest profile** (`['recs', user, 'profile', likes]`, 6 h): the user's most recent
   `likes` likes (Settings → Content → Likes to learn from: 60 / 200 / 500 / 1000, default
   200; `/user/likes` paged back by `before` = last `liked_timestamp`, so past offset 1000
   too; every like counts the same however old), ≤ 100 followed blogs (`/user/following`, 5 pages) and the
   Dashboard posts the Dashboard tab already loaded (else one `/user/dashboard` page).
   - Tag affinity: +1 per liked post carrying the tag (lower-cased, `#` stripped).
   - Blog affinity: author of a liked post +3, its original poster (trail root) +3, anyone
     else in its trail +1, each blog in a Dashboard post's trail +1 (the user's follows
     reblog from them). Followed and own blogs are excluded: the Dashboard has them.
   - Both are normalised so the strongest is 1. A failed source leaves the profile partial;
     all three failing throws, so nothing empty is cached.
2. **Rounds** (`['recs', user, 'round', likes, n]`, 6 h; a different `likes` is a
   different profile, so different rounds): round *n* reads the latest 20 posts of
   candidate blogs 4n … 4n+3 (by affinity; 3 in flight) and `/v2/timeline/search`
   `mode=top` for the *n*-th strongest tag. A failed blog or search adds nothing. Up to 10
   rounds per profile (`max(⌈candidates / 4⌉, tags)`).
3. **Ranking** (`rankPosts`): drop posts without media, already liked, by excluded blogs,
   or whose root post an earlier round picked; keep the best-scoring reblog per root.
   Score = `(3·tags + 2·blog + popularity) · ½^(age / 7 days)`, with `tags` = summed tag
   affinity (≤ 2), `blog` = the better of author and original poster, `popularity` =
   `log10(notes + 1) / 5`. Greedy order in which each further post from one blog counts
   × 0.6, so a prolific blog does not fill the page.
4. **Mixing** (`fetchForYouPage`): each page fetches Tumblr's next page and the next 10
   local picks (reading ≤ 2 new rounds) together and spreads the picks evenly through
   Tumblr's posts (`interleave`). Tumblr 403/404 ends its side quietly; a local failure adds
   nothing and keeps the local cursor for the next page. Paging stops when both sides are
   done.

Feedback is implicit: liking a pick feeds the next profile (6 h). Hide-seen, safe mode and
de-duplication by item id apply as on every feed.

## 5. Domain model

### 5.1 GalleryItem
```ts
type MediaKind = 'image' | 'gif' | 'video';
interface MediaVariant { url: string; width: number; height: number; type?: string }
interface GalleryItem {
  id: string;               // `${postId}:${blockIndex}` — one post may yield many items
  postId: string;           // id_string
  blogName: string;
  blogUuid?: string;
  reblogKey: string;
  postUrl: string;
  timestamp: number;        // unix seconds
  kind: MediaKind;
  variants: MediaVariant[]; // sorted widest → narrowest; for video this is the poster;
                            // for GIFs animated `.gif` entries only
  posterUrl?: string;       // GIFs: still frame (NPF `poster`) near grid width
  videoUrl?: string;        // native tumblr video only; embeds fall back to postUrl
  durationMs?: number;
  aspectRatio: number;      // width/height of the original, unclamped
  altText?: string;
  placeholderColor?: string;// NPF colors.c0 → '#rrggbb'
  tags: string[];
  summary: string;          // first text block / legacy caption, plain text, ≤ 280 chars
  noteCount?: number;
  liked?: boolean;
  isSensitive: boolean;     // post.is_nsfw || blog.is_adult || post flagged
  indexInPost: number; countInPost: number;
}
```

### 5.2 normalizePost(post): GalleryItem[]
- NPF (`type === 'blocks'` or `content` present): walk `content` **and every
  `trail[i].content`** (reblogs of photosets have media only in the trail);
  emit an item per `image` block and per `video` block with `provider === 'tumblr'`
  (other providers emit an image item from `poster` with `videoUrl` undefined).
  GIF detection: any variant `type === 'image/gif'` or url ends in `.gif`. A GIF item's
  `variants` keep only those animated entries; still frames (block-level `poster`, a
  media entry's own `poster`, non-GIF media) become `posterUrl` (the narrowest ≥ 540 px,
  else the widest).
- Legacy `photo` posts: `photos[]` → each has `original_size` + `alt_sizes`;
  GIF by extension. Legacy `video` with `video_url`: one item, poster from
  `thumbnail_url`. Other legacy types: no items.
- Posts with zero items are dropped from galleries (text posts).
- Never throw on unexpected shapes: zod schemas use `.passthrough()` and
  optional fields; a malformed post logs and yields `[]`.

### 5.3 pickVariant(variants, targetWidthPx)
Return the narrowest variant whose `width >= targetWidthPx`; if none, the widest.
Grid target = `columnWidthDp * PixelRatio.get()`; viewer target = screen width px.
Tumblr serves 75/100/250/400/500/540/640/1280/2048 widths; GIFs should prefer
≤ 540 in the grid for bandwidth: a GIF tile picks among `.gif` variants only
(`displayVariants`), the narrowest ≥ the column among those ≤ 540 px, else the largest
of them — never a still.

## 6. Networking details

- Base `https://api.tumblr.com`; constant `User-Agent: TumblrGallery/<version> (Android)`
  — Tumblr requires a consistent UA.
- Guest requests append `api_key=<consumer key>`, read per request from the effective
  credentials (§7: Settings first, then `EXPO_PUBLIC_TUMBLR_API_KEY`). With no key at all,
  `apiFetch` throws `MissingCredentialsError` before any network call (never retried), and
  screens gate their queries on `useApiKeyStatus()` instead. Authed requests send
  `Authorization: Bearer <token>` and omit `api_key`.
- Envelope: `{ meta: { status, msg }, response, errors? }` — parse `meta.status`
  before `response`.
- Errors: `ApiError { status, code?, detail?, retryAfterSec? }`. 429 → exponential
  backoff (1s, 2s, 4s, max 3 retries) honouring `Retry-After`; 401 on authed
  call → attempt one token refresh then sign out; 404 → typed `NotFound`.
- Budget: the consumer key allows 1000 calls/h. Explore preview strips are
  limited to 10 tags × 1 call, cached 1 h. Explore suggestions: ≤ 15 `/blog/{name}/following`
  calls (3 in flight, `['blog', name, 'following']`, 6 h, persisted) plus ≤ 4 extra
  `/user/following` pages for exclusion (`['suggestedBlogs', user, …]`, 1 h); past 100
  follows, only the shown rows (5, or ≤ 30 expanded) look up `/blog/{name}/info` (1 h); a
  follow refetches only `['following']`. For You local picks (§4.1): `likes / 20` like pages
  + ≤ 6 calls per 6 h for the profile (16 at the default 200 likes, 56 at 1000), then ≤ 5 per
  round (4 blogs + 1 search, cached 6 h), ≤ 2 new rounds per page and ≤ 10 rounds per
  profile: ≤ 66 calls per 6 h at the default, ≤ 106 at 1000 likes.

## 7. Authentication

**Bring your own credentials.** Tumblr's OAuth2 token endpoint requires `client_secret` and
documents no PKCE, so the app does not ship a secret at all: each user registers their own
Tumblr app and enters its **consumer key** and **consumer secret** in Settings → Tumblr API.
The secret is theirs, on their own device, so the direct exchange is fine in every build.

1. **Credentials store** (`src/api/credentials.ts`, React-free): `TumblrCredentials
   { consumerKey; consumerSecret? }`, trimmed, saved as one JSON value under
   `tumblr.credentials` in SecureStore (memory under jest). `load()` once, then synchronous
   `get()`. `features/credentials` mirrors it into a zustand store (`status`,
   `credentials`, `source: 'user'|'env'|'none'`, `hasApiKey`, `setCredentials`,
   `clearCredentials`); `useCredentialsBootstrap()` runs in `AuthProvider`, and the session
   bootstrap waits for it because refreshing a stored token needs the secret.
2. **Effective credentials** (`getEffectiveCredentials()`): the user-entered pair if any
   (never mixed with a baked-in secret), else `EXPO_PUBLIC_TUMBLR_API_KEY` /
   `EXPO_PUBLIC_TUMBLR_CLIENT_SECRET`, else none. `hasApiKey()` says whether guest
   requests are possible.
3. **Guest mode** (default): API-key-only; all public galleries work. Without a key, Explore,
   Search, Tag and Blog show the "Connect your Tumblr app" card (DESIGN §3.1).
4. **Sign in** (in-app WebView): `sessionController.signIn()` first calls
   `assertSignInConfigured()`; a missing key/secret toasts the reason with a "Settings"
   action, without opening the sign-in screen. Then `authorize()` (`features/auth/oauth.ts`)
   generates a 128-bit `state`, builds
   `https://www.tumblr.com/oauth2/authorize?client_id=<consumer key>&response_type=code&scope=basic write offline_access&state&redirect_uri`
   (`buildAuthorizeUrl`, no PKCE: Tumblr documents none), publishes `{ url, state,
   redirectUri }` to the zustand `useOAuthFlowStore` and pushes `/auth/sign-in` (a modal
   route; `SignInScreen` → `SignInWebView`). The WebView loads the authorize URL with
   persistent cookies (`incognito={false}`, `sharedCookiesEnabled`), so a Tumblr login is
   remembered. `onShouldStartLoadWithRequest` returns `false` for the callback URL (and
   `onLoadStart` catches it as a fallback), so it never loads; its `code`, `state`,
   `error`, `error_description` query params settle the `authorize()` promise:
   `{ status: 'success', code, redirectUri }`, or `OAuthError` (`state_mismatch` when
   `state` differs, `access_denied` → "Sign-in was cancelled", `provider_error`,
   `missing_code`). Cancel, the back gesture or any unmount resolve `{ status:
   'cancelled' }`; the store settles each flow once, so the dismissal after a success is a
   no-op. Load and HTTP errors show a message with Retry.
   **Callback URL** (`OAUTH_REDIRECT_URI`, `src/api/authorize.ts`):
   `https://0xbeef1eaf.github.io/tumblr-android/auth/callback`. Tumblr's app form only
   accepts http(s) callback URLs (it rejected `tumblrgallery://auth/callback`), so the
   callback is an https URL used purely as an identifier: it must match the user's app
   registration verbatim, but nothing is hosted or served there. Forks may override it
   with `EXPO_PUBLIC_OAUTH_REDIRECT_URI` (validated as https). Settings has a copy row.
   This replaces `expo-auth-session` and the `tumblrgallery://auth/callback` route; the
   `tumblrgallery` scheme stays for ordinary deep links.
   **Security note.** RFC 8252 discourages embedded WebViews for OAuth because the host app
   could read what the user types. Here the WebView is first-party (this open-source app,
   not a third party asking for Tumblr access) and the user supplies their own Tumblr app
   credentials, so the app is already the OAuth client acting for them; no page is
   injected with script and only the callback navigation is intercepted. The `state` check
   still guards the callback. Some identity providers (e.g. Google sign-in) refuse
   embedded WebViews; email/password sign-in on Tumblr works.
5. **Token exchange / refresh** (`src/api/auth.ts`, `resolveTokenEndpoint`), in order:
   - consumer secret entered in Settings → `POST https://api.tumblr.com/v2/oauth2/token`
     with `client_id` = consumer key and `client_secret`, in **all** builds;
   - secret from `EXPO_PUBLIC_TUMBLR_CLIENT_SECRET` → direct, **development builds only**
     (`__DEV__`); release builds ignore it;
   - `EXPO_PUBLIC_TOKEN_EXCHANGE_URL` → the optional proxy (`proxy/`), which adds its secret;
   - otherwise `AuthConfigError("Add your Tumblr app's consumer secret in Settings to sign
     in")` (or "consumer key and secret" when there is no key).
6. Tokens (`access_token`, `refresh_token`, `expires_at`) go in SecureStore, keyed per profile (`tumblr.oauth.tokens.<encodedProfileId>`).
   `client.ts` refreshes proactively when < 60 s remain, serialises
   concurrent refreshes with a single in-flight promise, and guards against stale 401s across profile switches.
   Adding a second profile opens `SignInWebView` with `incognito={true}` and `sharedCookiesEnabled={false}` so Tumblr prompts for the new account without clearing existing tokens; switching profiles preserves each profile's cached feeds, recommendations (`forYou`, `recs`, `suggestedBlogs`), seen posts, search history, and content settings via `profileScope`.
7. **Changing credentials**: saving new ones or "Remove credentials" signs out all profiles (tokens
   belong to the app that issued them) and drops the `blog`, `tagged`, `post`, `user`,
   `dashboard`, `forYou`, `likes`, `following`, `suggestedBlogs`, `notifications`, and `recs` queries.
8. `useSession()` exposes `{ status: 'guest'|'signedIn'|'loading', user, profiles, activeProfileId, signIn, addProfile, switchProfile, switchToGuest, signOut, signOutAll }`.

## 8. Performance budget

- Grid tile first paint ≤ 16 ms (no measurement; aspect ratio from data).
- Images: `expo-image` `cachePolicy="memory-disk"`, `recyclingKey=item.id`,
  `transition={200}`, `placeholder={{ backgroundColor }}`; grid variants ≤ 640 px.
- FlashList `estimatedItemSize` from median aspect; `drawDistance` 3 screens;
  `onEndReachedThreshold` 2 (screens).
- GIFs: at most 10 animating on screen (`MAX_ANIMATING_GIFS`). expo-image on Android does
  not reliably restart an animation when `autoplay` flips false → true on a recycled
  view, so a GIF tile that may not animate renders a still (`posterUrl`, else the GIF
  with `autoplay={false}`), and one that may renders the animated GIF with `autoplay` and
  an `Image` `key` that includes the play state, so it remounts and starts. On cellular
  with "Autoplay GIFs on cellular" off, no tile animates (still + `GIF` badge); the viewer
  still plays the GIF. Viewer GIF pages use `autoplay && active` and key the `Image` by
  `active`, so swiping back to a GIF restarts it.
- Network state: one app-lifetime `expo-network` listener (`src/lib/network.ts`) shared by
  every `useNetworkState()` via `useSyncExternalStore`; only changes to
  `isConnected`/`isCellular` re-render. The root layout feeds it to react-query's
  `onlineManager`, so offline queries pause (no retry storm) and resume on reconnect,
  while persisted pages stay browsable.
- Viewer prefetches ±1 page with `Image.prefetch`.
- Viewer read-ahead (`useViewerReadAhead`, owned by the gallery that opened the viewer):
  while fewer than `viewerBuffer` items are loaded past the current one, fetch the next
  page; re-checked when the viewer moves, a page arrives or a fetch settles, so thin pages
  are followed by another fetch. Stops after 5 fetches in a row that add nothing. The buffer
  is a setting for Dashboard and For You (`dashboardBuffer`, `forYouBuffer`), 10 elsewhere.
- Avoid re-renders: tiles memoised on `item.id` + `columnWidth` + `safeMode`.

## 9. Testing strategy

- `src/domain/*`: table-driven unit tests over fixtures (NPF photoset, NPF reblog
  with trail-only media, legacy photo, legacy video, text post → []).
- `src/api/client`: msw handlers for 200/401→refresh/429→retry/404; envelope parsing.
- Hooks: `renderHook` with a test QueryClient and msw.
- Components: `MasonryGallery` renders N tiles and opens the viewer store;
  `SearchBar` debounce and suggestions; `SettingsScreen` toggles persist.
- No live API calls in tests. `src/test/setup.ts` seeds the credentials store with
  `{ consumerKey: 'test' }` before each test; env fallbacks are unset under jest and tests
  that need them pass an `Env` explicitly.
- Smoke: `npx expo export --platform android` must succeed (Metro bundles the app) with no
  environment variables set.

## 10. Configuration & secrets

Credentials are runtime configuration: the user enters their Tumblr app's consumer key and
secret in Settings (SecureStore, §7). Nothing is required at build time, and `parseEnv`
accepts an empty environment.

`.env.example` lists the **optional** fallbacks for a pre-configured build:
```
EXPO_PUBLIC_TUMBLR_API_KEY=        # built-in consumer key ("Using built-in key")
EXPO_PUBLIC_TOKEN_EXCHANGE_URL=    # optional proxy: https://<worker>.workers.dev/token
EXPO_PUBLIC_TUMBLR_CLIENT_SECRET=  # dev builds only; ignored in release; never in EAS profiles
EXPO_PUBLIC_OAUTH_REDIRECT_URI=    # forks: own https callback URL (default OAUTH_REDIRECT_URI)
```
Values entered in Settings always win. `EXPO_PUBLIC_*` values are inlined into the bundle,
so a distributed build must never carry a secret; use the proxy instead.

`app.config.ts` reads these; `scheme: 'tumblrgallery'`; Android package
`com.tumblrgallery.app`; `android.blockedPermissions` keeps the manifest minimal
(`WRITE_EXTERNAL_STORAGE` not needed on API 29+; saving uses `expo-media-library`
scoped access).

## 11. Delivery phases

- **P0 Foundation**: scaffold, theme, nav shell, client, schemas, normalizer, tests, CI.
- **P1 Gallery + Search** (guest usable): tag/blog galleries, search, viewer, explore.
- **P2 Account**: OAuth2, dashboard, likes, follow, like/reblog, post detail actions.
- **P3 Polish**: settings, safe mode, cache controls, saving media, haptics, README, EAS.
