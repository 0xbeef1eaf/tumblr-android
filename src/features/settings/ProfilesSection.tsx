import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { avatarUrl } from '@/api/endpoints/blog';
import { useSession, type TumblrProfile } from '@/features/auth';
import { Icon, Pressable, Text } from '@/ui/primitives';
import { spacing, useTheme } from '@/ui/theme';

import { ConfirmSheet } from './ConfirmSheet';
import { SettingsRow } from './SettingsRow';
import { SettingsSection } from './SettingsSection';

const AVATAR_SIZE = 32;

/** Settings → Profiles: list saved profiles, switch or browse as guest, add or remove profiles. */
export function ProfilesSection() {
  const { colors } = useTheme();
  const {
    status,
    user,
    profiles: rawProfiles,
    activeProfileId,
    signIn,
    addProfile,
    switchProfile,
    switchToGuest,
    signOut,
  } = useSession();
  const profiles = rawProfiles ?? [];
  const [pendingRemove, setPendingRemove] = useState<TumblrProfile | null>(null);

  if (profiles.length === 0 && status !== 'signedIn') {
    return (
      <SettingsSection title="Profiles" testID="section-account">
        <SettingsRow
          label="Sign in to Tumblr"
          description={
            status === 'loading'
              ? 'Checking your session…'
              : 'Browsing works without an account. Sign in for your dashboard, likes, recommendations and follows.'
          }
          tone="accent"
          disabled={status === 'loading'}
          onPress={() => void signIn()}
          testID="row-sign-in"
        />
      </SettingsSection>
    );
  }

  const activeBlog = user?.primaryBlog ?? user?.name;
  const isGuest = status === 'guest' && activeProfileId === null;
  const pendingLabel = pendingRemove
    ? (pendingRemove.user.primaryBlog ?? pendingRemove.user.name ?? 'this profile')
    : '';

  return (
    <>
      <SettingsSection title="Profiles" testID="section-account">
        {profiles.map((profile) => {
          const blog = profile.user.primaryBlog ?? profile.user.name;
          const label = blog || 'Tumblr profile';
          const uri = profile.user.avatarUrl ?? (blog ? avatarUrl(blog, 64) : undefined);
          const isActive = status === 'signedIn' && activeProfileId === profile.id;

          return (
            <View key={profile.id} style={styles.profileRow}>
              <Pressable
                onPress={isActive ? undefined : () => void switchProfile(profile.id)}
                disabled={isActive}
                accessibilityLabel={isActive ? `${label}, active profile` : `Switch to ${label}`}
                testID={`row-profile-${profile.id}`}
                style={styles.profileMain}
              >
                {uri ? (
                  <Image
                    source={{ uri }}
                    style={[styles.avatar, { backgroundColor: colors.surfaceRaised }]}
                    contentFit="cover"
                  />
                ) : (
                  <View style={[styles.avatarFallback, { backgroundColor: colors.surfaceRaised }]}>
                    <Icon name="person-outline" size={16} tone="textSecondary" />
                  </View>
                )}
                <View style={styles.profileText}>
                  <Text variant="body" numberOfLines={1}>
                    {label}
                  </Text>
                  <Text variant="caption" tone="secondary" numberOfLines={1}>
                    {isActive ? 'Active profile' : 'Tap to switch'}
                  </Text>
                </View>
              </Pressable>
              {isActive ? (
                <Text variant="caption" tone="accent" style={styles.activeLabel}>
                  Active
                </Text>
              ) : (
                <Pressable
                  onPress={() => setPendingRemove(profile)}
                  accessibilityLabel={`Remove ${label}`}
                  testID={`row-remove-profile-${profile.id}`}
                  style={styles.removeButton}
                >
                  <Text variant="caption" tone="danger">
                    Remove
                  </Text>
                </Pressable>
              )}
            </View>
          );
        })}

        {profiles.length > 0 ? (
          <SettingsRow
            label="Browse as guest"
            description={
              isGuest
                ? 'Currently browsing as guest'
                : 'Switch out of your feeds without removing saved profiles'
            }
            onPress={isGuest ? undefined : () => void switchToGuest()}
            trailing={
              isGuest ? (
                <Text variant="caption" tone="accent">
                  Active
                </Text>
              ) : undefined
            }
            testID="row-guest-mode"
          />
        ) : null}

        {profiles.length > 0 ? (
          <SettingsRow
            label="Add another profile"
            description="Sign into another Tumblr account with its own feeds and recommendations"
            tone="accent"
            onPress={() => void addProfile()}
            testID="row-add-profile"
          />
        ) : null}

        {status === 'signedIn' ? (
          <SettingsRow
            label="Sign out"
            description={activeBlog ? `Signed in as ${activeBlog}` : 'Signed in'}
            tone="danger"
            onPress={() => void signOut()}
            testID="row-sign-out"
          />
        ) : null}
      </SettingsSection>

      <ConfirmSheet
        visible={pendingRemove !== null}
        title={pendingLabel ? `Remove ${pendingLabel}?` : 'Remove profile?'}
        message="This signs out of the profile and removes its saved feeds, search history, and content settings from this device."
        confirmLabel="Remove"
        onConfirm={() => {
          if (!pendingRemove) return;
          const targetId = pendingRemove.id;
          setPendingRemove(null);
          void signOut(targetId);
        }}
        onCancel={() => setPendingRemove(null)}
        testID="confirm-remove-profile"
      />
    </>
  );
}

const styles = StyleSheet.create({
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    minHeight: 56,
  },
  profileMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  profileText: { flex: 1, gap: 2 },
  avatar: { width: AVATAR_SIZE, height: AVATAR_SIZE, borderRadius: AVATAR_SIZE / 2 },
  avatarFallback: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activeLabel: { paddingHorizontal: spacing.sm },
  removeButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
});
