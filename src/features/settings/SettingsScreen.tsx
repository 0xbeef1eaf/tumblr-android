import Constants from 'expo-constants';
import * as Linking from 'expo-linking';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSession } from '@/features/auth';
import { Text } from '@/ui/primitives';
import { spacing, useTheme } from '@/ui/theme';

import { ColumnsControl } from './ColumnsControl';
import { FeedBufferSection } from './FeedBufferSection';
import { ConfirmSheet } from './ConfirmSheet';
import { SettingsRow, SettingsSwitchRow } from './SettingsRow';
import { SettingsSection } from './SettingsSection';
import { SegmentedControl } from './SegmentedControl';
import { LIKES_HISTORY_OPTIONS, useSettingsStore } from './settingsStore';
import { TumblrApiSection } from './TumblrApiSection';
import { useStorageActions, type StorageAction } from './useStorageActions';

export const API_TERMS_URL = 'https://www.tumblr.com/docs/en/api_agreement';
export const API_DOCS_URL = 'https://github.com/tumblr/docs';

const CONFIRM_COPY: Record<StorageAction, { title: string; message: string; label: string }> = {
  cache: {
    title: 'Clear image cache?',
    message: 'Downloaded images will be fetched again the next time you view them.',
    label: 'Clear cache',
  },
  history: {
    title: 'Clear search history?',
    message: 'Your recent searches will be removed from this device.',
    label: 'Clear history',
  },
  seen: {
    title: 'Clear seen posts?',
    message: 'Everything you have scrolled past will count as unseen again.',
    label: 'Clear',
  },
};

function AccountSection() {
  const { status, user, signIn, signOut } = useSession();
  if (status === 'signedIn') {
    const blog = user?.primaryBlog ?? user?.name;
    return (
      <SettingsSection title="Account" testID="section-account">
        <SettingsRow
          label="Sign out"
          description={blog ? `Signed in as ${blog}` : 'Signed in'}
          tone="danger"
          onPress={() => void signOut()}
          testID="row-sign-out"
        />
      </SettingsSection>
    );
  }
  return (
    <SettingsSection title="Account" testID="section-account">
      <SettingsRow
        label="Sign in to Tumblr"
        description={
          status === 'loading'
            ? 'Checking your session…'
            : 'Browsing works without an account. Sign in for your dashboard, likes and follows.'
        }
        tone="accent"
        disabled={status === 'loading'}
        onPress={() => void signIn()}
        testID="row-sign-in"
      />
    </SettingsSection>
  );
}

function GridSection() {
  const columns = useSettingsStore((s) => s.columns);
  const setColumns = useSettingsStore((s) => s.setColumns);
  const showBlogName = useSettingsStore((s) => s.showBlogName);
  const setShowBlogName = useSettingsStore((s) => s.setShowBlogName);
  return (
    <SettingsSection title="Grid" testID="section-grid">
      <SettingsRow
        label="Columns"
        trailing={<ColumnsControl value={columns} onChange={setColumns} />}
      />
      <SettingsSwitchRow
        label="Show blog name"
        description="Overlay the blog name on gallery tiles"
        value={showBlogName}
        onValueChange={setShowBlogName}
        testID="row-show-blog-name"
      />
    </SettingsSection>
  );
}

function ContentSection() {
  const safeMode = useSettingsStore((s) => s.safeMode);
  const setSafeMode = useSettingsStore((s) => s.setSafeMode);
  const gifsOnCellular = useSettingsStore((s) => s.autoplayGifsOnCellular);
  const setGifsOnCellular = useSettingsStore((s) => s.setAutoplayGifsOnCellular);
  const video = useSettingsStore((s) => s.autoplayVideo);
  const setVideo = useSettingsStore((s) => s.setAutoplayVideo);
  const hideSeen = useSettingsStore((s) => s.hideSeenPosts);
  const setHideSeen = useSettingsStore((s) => s.setHideSeenPosts);
  const localPicks = useSettingsStore((s) => s.forYouLocalPicks);
  const setLocalPicks = useSettingsStore((s) => s.setForYouLocalPicks);
  const likesHistory = useSettingsStore((s) => s.forYouLikesHistory);
  const setLikesHistory = useSettingsStore((s) => s.setForYouLikesHistory);
  return (
    <SettingsSection title="Content" testID="section-content">
      <SettingsSwitchRow
        label="Safe mode"
        description="Blur posts flagged as sensitive"
        value={safeMode}
        onValueChange={setSafeMode}
        testID="row-safe-mode"
      />
      <SettingsSwitchRow
        label="Autoplay GIFs on cellular"
        description="Off: gallery GIFs show their first frame on mobile data"
        value={gifsOnCellular}
        onValueChange={setGifsOnCellular}
        testID="row-autoplay-gifs-cellular"
      />
      <SettingsSwitchRow
        label="Autoplay video"
        value={video}
        onValueChange={setVideo}
        testID="row-autoplay-video"
      />
      <SettingsSwitchRow
        label="Hide posts you've seen"
        description="Dashboard and For You skip images and videos you've already scrolled past, including reblogs of them"
        value={hideSeen}
        onValueChange={setHideSeen}
        testID="row-hide-seen"
      />
      <SettingsSwitchRow
        label="Local picks in For You"
        description="Mix in posts this device picks from the blogs and tags you like. Uses more API calls"
        value={localPicks}
        onValueChange={setLocalPicks}
        testID="row-for-you-local-picks"
      />
      {localPicks ? (
        <SettingsRow
          label="Likes to learn from"
          description="How far back in your likes the local picks look. More likes reflect older tastes and use more API calls"
          trailing={
            <SegmentedControl
              options={LIKES_HISTORY_OPTIONS}
              value={likesHistory}
              onChange={setLikesHistory}
              label="Likes to learn from"
              optionLabel={(option) => `${option} likes`}
              testIDPrefix="likes-history"
              compact
            />
          }
          testID="row-likes-history"
        />
      ) : null}
    </SettingsSection>
  );
}

function AboutSection() {
  const version = Constants.expoConfig?.version ?? '1.0.0';
  return (
    <SettingsSection title="About" testID="section-about">
      <SettingsRow label="Version" trailing={<Text tone="secondary">{version}</Text>} />
      <SettingsRow
        label="Tumblr API terms"
        onPress={() => void Linking.openURL(API_TERMS_URL)}
        testID="row-api-terms"
      />
      <SettingsRow
        label="Tumblr API documentation"
        onPress={() => void Linking.openURL(API_DOCS_URL)}
        testID="row-api-docs"
      />
      <SettingsRow
        label="Open-source licences"
        description="Tumblr Gallery is MIT licensed and built on Expo, React Native and other open-source packages; see the repository for each licence."
      />
    </SettingsSection>
  );
}

/** Settings tab (DESIGN §3.8). */
export function SettingsScreen() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const storage = useStorageActions();
  const copy = storage.pending ? CONFIRM_COPY[storage.pending] : null;

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]} testID="settings-screen">
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingTop: insets.top + spacing.lg, paddingBottom: insets.bottom + spacing.xxl },
        ]}
      >
        <Text variant="title" accessibilityRole="header" style={styles.heading}>
          Settings
        </Text>
        <TumblrApiSection />
        <AccountSection />
        <GridSection />
        <FeedBufferSection />
        <ContentSection />
        <SettingsSection title="Storage" testID="section-storage">
          <SettingsRow
            label="Clear image cache"
            onPress={() => storage.request('cache')}
            testID="row-clear-cache"
          />
          <SettingsRow
            label="Clear search history"
            onPress={() => storage.request('history')}
            testID="row-clear-history"
          />
          <SettingsRow
            label="Clear seen posts"
            description="Posts hidden by “Hide posts you've seen” show up again"
            onPress={() => storage.request('seen')}
            testID="row-clear-seen"
          />
        </SettingsSection>
        <AboutSection />
      </ScrollView>
      <ConfirmSheet
        visible={copy !== null}
        title={copy?.title ?? ''}
        message={copy?.message ?? ''}
        confirmLabel={copy?.label ?? 'Confirm'}
        onConfirm={() => void storage.confirm()}
        onCancel={storage.cancel}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: spacing.lg },
  heading: { marginBottom: spacing.xl },
});
