import { router } from 'expo-router';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { MasonryGallery } from '@/features/gallery';
import { useSetting } from '@/features/settings/settingsStore';
import { MessageView } from '@/features/tag/MessageView';
import { Text } from '@/ui/primitives';
import { spacing, useTheme } from '@/ui/theme';

import { SignInPrompt } from './SignInPrompt';
import { FOR_YOU_RESET_AFTER, isForYouUnavailable, useForYou } from './useForYou';
import { useIsLiked, useToggleLike } from './useLike';
import { useFeedHideSeen, useFeedRefresh } from './useFeedRefresh';
import { useSession } from './useSession';

function ForYouGallery() {
  const hideSeen = useFeedHideSeen();
  const feed = useForYou({ filterItems: hideSeen.filterItems });
  const { refresh, refreshCount } = useFeedRefresh('forYou', feed, hideSeen, {
    resetAfter: FOR_YOU_RESET_AFTER,
  });
  const onLike = useToggleLike();
  const isLiked = useIsLiked();
  const viewerBuffer = useSetting('forYouBuffer');

  // With local picks on, a refused Tumblr feed is skipped and never surfaces here.
  if (isForYouUnavailable(feed.error)) {
    return (
      <MessageView
        icon="sparkles-outline"
        title="For You isn't available"
        body="Tumblr doesn't offer this feed to third-party apps right now. Turn on Local picks in For You in Settings to get posts picked on this device instead."
        actionLabel="Go to Dashboard"
        onAction={() => router.navigate('/dashboard')}
        testID="for-you-unavailable"
      />
    );
  }
  if (feed.error && feed.items.length === 0) {
    return (
      <MessageView
        icon="cloud-offline-outline"
        title="Couldn't load For You"
        body="Check your connection and try again."
        actionLabel="Try again"
        onAction={() => void feed.refetch()}
        testID="for-you-error"
      />
    );
  }

  return (
    <MasonryGallery
      items={feed.items}
      isLoading={feed.isLoading}
      isFetchingNextPage={feed.isFetchingNextPage}
      hasNextPage={feed.hasNextPage}
      onEndReached={() => void feed.fetchNextPage()}
      onRefresh={refresh}
      scrollToTopSignal={refreshCount}
      isRefetching={feed.isRefetching}
      onLike={onLike}
      isLiked={isLiked}
      viewerBuffer={viewerBuffer}
      emptyState={
        hideSeen.filterItems ? (
          <View style={styles.center} testID="for-you-caught-up">
            <Text variant="heading" align="center">
              You’re all caught up
            </Text>
            <Text variant="body" tone="secondary" align="center">
              Posts you’ve already seen are hidden. Pull down or tap refresh to check for new ones,
              or turn this off in Settings.
            </Text>
          </View>
        ) : (
          <View style={styles.center} testID="for-you-empty">
            <Text variant="heading" align="center">
              Nothing for you yet
            </Text>
            <Text variant="body" tone="secondary" align="center">
              Like a few posts and follow a few blogs: Tumblr and this device will start picking
              posts for you here.
            </Text>
          </View>
        )
      }
      testID="for-you-gallery"
    />
  );
}

/** For You tab: Tumblr's recommendations; guests are asked to sign in (DESIGN §3.2b). */
export function ForYouScreen() {
  const { colors } = useTheme();
  const { status, activeProfileId } = useSession();
  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      {status === 'signedIn' ? (
        <ForYouGallery key={activeProfileId ?? 'active'} />
      ) : status === 'loading' ? (
        <View style={styles.center} testID="for-you-loading">
          <ActivityIndicator color={colors.accent} />
        </View>
      ) : (
        <SignInPrompt
          icon="sparkles-outline"
          title="For You"
          body="Sign in to Tumblr to see photos, GIFs and video picked for you."
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.sm,
  },
});
