import { Image } from 'expo-image';
import { router } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { avatarUrl } from '@/api/endpoints/blog';
import { Icon, Pressable, Sheet, Text } from '@/ui/primitives';
import { radius, spacing, useTheme } from '@/ui/theme';

import { useSession, type Session } from './useSession';

export type SwitcherSession = Pick<
  Session,
  'status' | 'profiles' | 'activeProfileId' | 'switchProfile' | 'switchToGuest' | 'addProfile'
>;

export interface ProfileSwitcherSheetProps {
  visible: boolean;
  onClose: () => void;
  /** Optional session override (used when a parent screen provides mocked `useSession`). */
  session?: SwitcherSession;
}

const AVATAR_SIZE = 40;

/** Bottom sheet listing saved Tumblr profiles, guest browsing, and "Add Tumblr profile". */
export function ProfileSwitcherSheet({ visible, onClose, session }: ProfileSwitcherSheetProps) {
  const { colors } = useTheme();
  const currentSession = useSession();
  const {
    status,
    profiles: rawProfiles,
    activeProfileId,
    switchProfile,
    switchToGuest,
    addProfile,
  } = session ?? currentSession;
  const profiles = rawProfiles ?? [];
  const isGuest = status === 'guest' && activeProfileId === null;

  return (
    <Sheet visible={visible} onClose={onClose} title="Profiles" testID="profile-switcher-sheet">
      <ScrollView style={styles.list} bounces={false}>
        {profiles.map((profile) => {
          const blog = profile.user.primaryBlog ?? profile.user.name;
          const label = blog || 'Tumblr profile';
          const uri = profile.user.avatarUrl ?? (blog ? avatarUrl(blog, 64) : undefined);
          const isActive = status === 'signedIn' && activeProfileId === profile.id;

          return (
            <View key={profile.id} style={styles.row}>
              <Pressable
                onPress={() => {
                  onClose();
                  if (!isActive) void switchProfile(profile.id);
                }}
                accessibilityLabel={isActive ? `${label}, active profile` : `Switch to ${label}`}
                accessibilityState={{ selected: isActive }}
                testID={`profile-option-${profile.id}`}
                style={styles.rowMain}
              >
                {uri ? (
                  <Image
                    source={{ uri }}
                    style={[styles.avatar, { backgroundColor: colors.surface }]}
                    contentFit="cover"
                  />
                ) : (
                  <View style={[styles.avatarFallback, { backgroundColor: colors.surface }]}>
                    <Icon name="person-outline" size={20} tone="textSecondary" />
                  </View>
                )}
                <View style={styles.rowText}>
                  <Text variant="bodyStrong" numberOfLines={1}>
                    {label}
                  </Text>
                  <Text
                    variant="caption"
                    tone={isActive ? 'accent' : 'secondary'}
                    numberOfLines={1}
                  >
                    {isActive ? 'Active profile' : 'Tap to switch'}
                  </Text>
                </View>
                {isActive ? <Icon name="checkmark-circle" size={20} color={colors.accent} /> : null}
              </Pressable>
              {isActive && blog ? (
                <Pressable
                  onPress={() => {
                    onClose();
                    router.push(`/blog/${encodeURIComponent(blog)}`);
                  }}
                  accessibilityLabel={`View ${blog}`}
                  testID="profile-view-blog"
                  style={[styles.viewBlog, { borderColor: colors.border }]}
                >
                  <Icon name="open-outline" size={18} tone="textSecondary" />
                </Pressable>
              ) : null}
            </View>
          );
        })}

        {profiles.length > 0 ? (
          <Pressable
            onPress={() => {
              onClose();
              void switchToGuest();
            }}
            accessibilityLabel="Browse as guest"
            accessibilityState={{ selected: isGuest }}
            testID="profile-option-guest"
            style={styles.rowMain}
          >
            <View style={[styles.avatarFallback, { backgroundColor: colors.surface }]}>
              <Icon name="person-outline" size={20} tone="textSecondary" />
            </View>
            <View style={styles.rowText}>
              <Text variant="bodyStrong">Browse as guest</Text>
              <Text variant="caption" tone={isGuest ? 'accent' : 'secondary'}>
                {isGuest ? 'Active' : 'Saved profiles stay ready'}
              </Text>
            </View>
            {isGuest ? <Icon name="checkmark-circle" size={20} color={colors.accent} /> : null}
          </Pressable>
        ) : null}
      </ScrollView>

      <View style={[styles.divider, { backgroundColor: colors.border }]} />

      <Pressable
        onPress={() => {
          onClose();
          void addProfile();
        }}
        accessibilityLabel="Add Tumblr profile"
        testID="profile-add"
        style={styles.addRow}
      >
        <View style={[styles.avatarFallback, { backgroundColor: colors.surface }]}>
          <Icon name="add" size={20} color={colors.accent} />
        </View>
        <Text variant="bodyStrong" tone="accent">
          Add Tumblr profile
        </Text>
      </Pressable>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  list: { maxHeight: 320 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  rowText: { flex: 1, gap: 2 },
  avatar: { width: AVATAR_SIZE, height: AVATAR_SIZE, borderRadius: AVATAR_SIZE / 2 },
  avatarFallback: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewBlog: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
  },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: spacing.sm },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.xs,
  },
});
