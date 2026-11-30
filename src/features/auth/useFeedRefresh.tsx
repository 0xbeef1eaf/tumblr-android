import { useCallback, useEffect, useState } from 'react';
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

/**
 * Refresh for a personalised feed tab: wires up the header button (pull-to-refresh is easy
 * to miss and only works at the top of the list), scrolls back to the top, and moves the
 * hide-seen cut-off to the refresh so everything already seen drops out.
 */
export function useFeedRefresh(
  name: RefreshableFeed,
  feed: GalleryFeed,
  hideSeen: HideSeen,
): FeedRefresh {
  const [refreshCount, setRefreshCount] = useState(0);
  const { refreshing } = hideSeen;
  const feedRefresh = feed.refresh;

  const refresh = useCallback(() => {
    setRefreshCount((n) => n + 1);
    void refreshing(feedRefresh);
  }, [refreshing, feedRefresh]);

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
