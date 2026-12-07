import { useMemo, useState } from 'react';

import type { GalleryItem } from '@/domain/galleryItem';
import {
  GUEST_PROFILE_SCOPE,
  getActiveProfileScope,
  subscribeProfileScope,
} from '@/lib/profileScope';
import { createKeyValueStore, type KeyValueStore } from '@/lib/storage';

/**
 * "Seen" history for the hide-seen-posts filter: media that has been on screen (grid tile
 * or viewer page), keyed by the media itself so every reblog of an image shares one entry.
 * Kept outside zustand on purpose: it changes on every scroll, nothing renders from it, and
 * a debounced write keeps MMKV traffic low.
 */

const STORAGE_KEY = 'seen';
/** Oldest entries are dropped beyond this (≈ 60 bytes each on disk). */
export const MAX_SEEN = 10_000;
const FLUSH_DELAY_MS = 2_000;

let storage: KeyValueStore | null = null;
let currentScope = getActiveProfileScope();
let seen: Map<string, number> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function storageKeyFor(scope: string): string {
  return scope === GUEST_PROFILE_SCOPE ? STORAGE_KEY : `${STORAGE_KEY}:${scope}`;
}

function store(): KeyValueStore {
  storage ??= createKeyValueStore('tumblr-gallery-seen');
  return storage;
}

function entries(): Map<string, number> {
  if (seen) return seen;
  seen = new Map();
  try {
    const raw = store().getString(storageKeyFor(currentScope));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number') {
          seen.set(entry[0], entry[1]);
        }
      }
    }
  } catch {
    // Corrupt history: start over rather than crash the feed.
  }
  return seen;
}

function flush() {
  flushTimer = null;
  const map = entries();
  // Map keeps insertion order and markSeen re-inserts, so the oldest come first.
  const excess = map.size - MAX_SEEN;
  if (excess > 0) {
    let dropped = 0;
    for (const key of map.keys()) {
      if (dropped++ >= excess) break;
      map.delete(key);
    }
  }
  store().set(storageKeyFor(currentScope), JSON.stringify([...map]));
}

function scheduleFlush() {
  if (flushTimer === null) flushTimer = setTimeout(flush, FLUSH_DELAY_MS);
}

subscribeProfileScope((nextScope) => {
  if (nextScope === currentScope) return;
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
    flush();
  }
  currentScope = nextScope;
  seen = null;
});

/**
 * Identity of an item's media, shared by every reblog of it. Tumblr media URLs start with a
 * per-file hash (`64.media.tumblr.com/<hash>/…/s640x960/…`) that does not change with size;
 * other URLs fall back to the file name without size suffix or extension.
 */
export function mediaKey(item: GalleryItem): string {
  const url = item.variants[0]?.url ?? item.posterUrl ?? item.videoUrl ?? item.embedUrl;
  if (!url) return `item:${item.id}`;
  const bare = url.split(/[?#]/)[0] ?? url;
  const path = bare.replace(/^[a-z]+:\/\/[^/]+/i, '');
  const first = path.split('/').find(Boolean) ?? '';
  if (/^[0-9a-f]{16,}$/i.test(first)) return `media:${first}`;
  // Anything else: the whole URL minus size markers (`/s640x960/`, `_1280.jpg`) and scheme.
  const sizeless = bare
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/\/s\d+x\d+[^/]*\//g, '/')
    .replace(/_\d+(\.[a-z0-9]+)$/i, '$1');
  return `media:${sizeless}`;
}

/** Record items as seen now (debounced write). */
export function markSeen(items: readonly GalleryItem[], now = Date.now()) {
  if (items.length === 0) return;
  const map = entries();
  for (const item of items) {
    const key = mediaKey(item);
    map.delete(key);
    map.set(key, now);
  }
  scheduleFlush();
}

/** When the media was last on screen, if ever. */
export function seenAt(key: string): number | undefined {
  return entries().get(key);
}

export function seenCount(): number {
  return entries().size;
}

export function clearSeen() {
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
  seen = new Map();
  store().remove(storageKeyFor(currentScope));
}

/** Clear seen history for a specific profile id (used when signing out of that profile). */
export function clearSeenForProfile(profileId: string): void {
  const scope = profileId.trim() || GUEST_PROFILE_SCOPE;
  if (scope === currentScope) {
    clearSeen();
    return;
  }
  store().remove(storageKeyFor(scope));
}

/** Move pre-multi-profile seen history to the upgraded profile if that profile has none yet. */
export function migrateLegacySeenToProfile(profileId: string): void {
  const target = profileId.trim();
  if (!target || target === GUEST_PROFILE_SCOPE) return;
  if (currentScope === GUEST_PROFILE_SCOPE && flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
    flush();
  }
  const s = store();
  const legacyRaw = s.getString(STORAGE_KEY);
  if (legacyRaw === undefined) return;
  const targetKey = storageKeyFor(target);
  if (s.getString(targetKey) === undefined) {
    s.set(targetKey, legacyRaw);
  }
  s.remove(STORAGE_KEY);
  if (currentScope === GUEST_PROFILE_SCOPE || currentScope === target) {
    seen = null;
  }
}

/** Write pending entries now (tests, app backgrounding). */
export function flushSeen() {
  if (flushTimer !== null) clearTimeout(flushTimer);
  flush();
}

/** Test hook: forget the in-memory copy (as after a restart); the next read loads storage. */
export function resetSeenForTest() {
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
  seen = null;
  currentScope = getActiveProfileScope();
}

/**
 * Drops items whose media was seen before `since`, and repeats of media already earlier in
 * the list (reblogs of the same post). Media seen after `since` stays, so tiles do not
 * vanish while you look at them.
 */
export function hideSeen(items: GalleryItem[], since: number): GalleryItem[] {
  const inList = new Set<string>();
  return items.filter((item) => {
    const key = mediaKey(item);
    if (inList.has(key)) return false;
    inList.add(key);
    const at = seenAt(key);
    return at === undefined || at >= since;
  });
}

export interface HideSeen {
  /** For `useGalleryPaging`'s `filterItems`; `undefined` while the setting is off. */
  filterItems?: (items: GalleryItem[]) => GalleryItem[];
  /**
   * Wraps a refresh: once it settles, everything seen before it started is hidden. The
   * cut-off is the start time so the refreshed tiles, already on screen, stay.
   */
  refreshing: (refresh: () => unknown) => Promise<void>;
}

/** Hide-seen filter for a feed, starting from when the feed was opened (or last refreshed). */
export function useHideSeen(enabled: boolean): HideSeen {
  const [since, setSince] = useState(() => Date.now());
  return useMemo(
    () => ({
      filterItems: enabled ? (items: GalleryItem[]) => hideSeen(items, since) : undefined,
      refreshing: async (refresh: () => unknown) => {
        const startedAt = Date.now();
        try {
          await refresh();
        } finally {
          setSince(startedAt);
        }
      },
    }),
    [enabled, since],
  );
}
