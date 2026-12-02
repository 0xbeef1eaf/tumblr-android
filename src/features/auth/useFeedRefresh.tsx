import { onlineManager } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet } from 'react-native';
import { create } from 'zustand';

import { useHideSeen, type HideSeen } from '@/features/gallery';
import { useSetting } from '@/features/settings/settingsStore';
import { Icon, Pressable } from '@/ui/primitives';
import { spacing, useTheme } from '@/ui/theme';

import type { GalleryFeed } from './feed';

export type RefreshableFeed = 'dashboard' | 'forYou';

interface FeedHandle {
  refresh: () => void;
  busy: boolean;
}

/** Refresh handlers of the mounted feed tabs, for the header button the tab layout renders. */
const useFeedHandles = create<Partial<Record<RefreshableFeed, FeedHandle>>>(() => ({}));

/** How many times each feed's tab was pressed (the tab layout reports `tabPress`). */
const useFeedVisits = create<Partial<Record<RefreshableFeed, number>>>(() => ({}));

/**
 * `listeners` for a feed tab's `Tabs.Screen`: a tab press is "navigating to the feed",
 * which may start it over (see `resetAfter`). Coming back from a screen stacked on top,
 * such as the viewer, is not a visit and keeps the user's place.
 */
export function feedTabListeners(feed: RefreshableFeed) {
  return { tabPress: () => markFeedVisit(feed) };
}

export function markFeedVisit(feed: RefreshableFeed): void {
  useFeedVisits.setState((s) => ({ [feed]: (s[feed] ?? 0) + 1 }));
}

/**
 * Refresh button for a feed tab's header (`headerRight` in the tab layout). Renders nothing
 * while the feed is not mounted, e.g. for guests who see the sign-in prompt instead.
 */
export function FeedRefreshButton({ feed }: { feed: RefreshableFeed }) {
  const { colors } = useTheme();
  const handle = useFeedHandles((s) => s[feed]);
  if (!handle) return null;
  return (
    <Pressable
      onPress={handle.refresh}
      disabled={handle.busy}
      accessibilityLabel="Refresh feed"
      style={styles.button}
      testID={`${feed}-refresh`}
    >
      {handle.busy ? (
        <ActivityIndicator color={colors.accent} />
      ) : (
        <Icon name="refresh" size={22} color={colors.text} />
      )}
    </Pressable>
  );
}

/** Settings → Hide posts you've seen, for a feed tab (pass `filterItems` to the feed hook). */
export function useFeedHideSeen(): HideSeen {
  return useHideSeen(useSetting('hideSeenPosts'));
}

export interface FeedRefresh {
  /** Pull-to-refresh and the header button: start over from page one. */
  refresh: () => void;
  /** Bumped on every refresh; `MasonryGallery` scrolls to the top when it changes. */
  refreshCount: number;
}

export interface FeedRefreshOptions {
  /**
   * When the user navigates to the tab (`markFeedVisit`) and page one is older than this
   * (ms), the feed starts over: every loaded post is dropped and page one is fetched again.
   * Needs `feed.reset` and `feed.refreshedAt`.
   */
  resetAfter?: number;
}

/** A loaded feed whose page one was fetched more than `maxAge` ms before `now`. */
export function isFeedStale(refreshedAt: number | undefined, maxAge: number, now = Date.now()) {
  return refreshedAt !== undefined && now - refreshedAt > maxAge;
}

/**
 * Refresh for a personalised feed tab: wires up the header button (pull-to-refresh is easy
 * to miss and only works at the top of the list), scrolls back to the top, and moves the
 * hide-seen cut-off to the refresh so everything already seen drops out. With
 * `resetAfter`, an old feed is fully refreshed when the tab is opened.
 */
export function useFeedRefresh(
  name: RefreshableFeed,
  feed: GalleryFeed,
  hideSeen: HideSeen,
  { resetAfter }: FeedRefreshOptions = {},
): FeedRefresh {
  const [refreshCount, setRefreshCount] = useState(0);
  const { refreshing } = hideSeen;
  const { refresh: feedRefresh, reset: feedReset, refreshedAt } = feed;

  const refresh = useCallback(() => {
    setRefreshCount((n) => n + 1);
    void refreshing(feedRefresh);
  }, [refreshing, feedRefresh]);

  // Each visit is checked once, as soon as there are pages to judge (the persisted cache
  // may still be restoring when the tab first mounts).
  const visit = useFeedVisits((s) => s[name] ?? 0);
  const checkedVisit = useRef(0);
  useEffect(() => {
    if (resetAfter === undefined || !feedReset || refreshedAt === undefined) return;
    if (visit === checkedVisit.current) return;
    checkedVisit.current = visit;
    // Offline, the old posts beat an empty list that cannot load.
    if (!isFeedStale(refreshedAt, resetAfter) || !onlineManager.isOnline()) return;
    // No scroll signal needed: the emptied gallery shows a loader, then remounts at the top.
    void refreshing(feedReset);
  }, [resetAfter, feedReset, visit, refreshedAt, refreshing]);

  const busy = feed.isRefetching;
  useEffect(() => {
    useFeedHandles.setState({ [name]: { refresh, busy } });
  }, [name, refresh, busy]);
  useEffect(() => () => useFeedHandles.setState({ [name]: undefined }), [name]);

  return { refresh, refreshCount };
}

const styles = StyleSheet.create({
  button: { alignItems: 'center', justifyContent: 'center', marginRight: spacing.sm },
});
