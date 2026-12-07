import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { avatarUrl } from '@/api/endpoints/blog';
import { Icon, Pressable } from '@/ui/primitives';
import { spacing, useTheme } from '@/ui/theme';

import { ProfileSwitcherSheet } from './ProfileSwitcherSheet';
import { useSession, type Session } from './useSession';

export interface ProfileHeaderButtonProps {
  size?: number;
  testID?: string;
  /** Optional session override (used when a parent screen provides mocked `useSession`). */
  session?: Session;
}

/**
 * Header avatar trigger that opens `ProfileSwitcherSheet`. Shown whenever the user is signed in
 * or has at least one saved profile while browsing as a guest.
 */
export function ProfileHeaderButton({
  size = 28,
  testID = 'profile-switcher-button',
  session,
}: ProfileHeaderButtonProps) {
  const { colors } = useTheme();
  const currentSession = useSession();
  const resolved = session ?? currentSession;
  const { status, user, profiles: rawProfiles } = resolved;
  const profiles = rawProfiles ?? [];
  const [open, setOpen] = useState(false);

  if (status !== 'signedIn' && profiles.length === 0) return null;

  const blog = status === 'signedIn' ? (user?.primaryBlog ?? user?.name) : undefined;
  const uri =
    status === 'signedIn'
      ? (user?.avatarUrl ?? (blog ? avatarUrl(blog, 64) : undefined))
      : undefined;
  const accessibilityLabel =
    status === 'signedIn'
      ? `Switch profile${blog ? `, active: ${blog}` : ''}`
      : 'Switch profile, guest mode';

  const avatarStyle = {
    width: size,
    height: size,
    borderRadius: size / 2,
    backgroundColor: colors.surface,
  };

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
        style={styles.button}
      >
        {uri ? (
          <Image source={{ uri }} style={avatarStyle} contentFit="cover" />
        ) : (
          <View style={[styles.fallback, avatarStyle]}>
            <Icon name="person-outline" size={Math.round(size * 0.56)} tone="textSecondary" />
          </View>
        )}
        <Icon name="chevron-down" size={14} tone="textSecondary" />
      </Pressable>
      <ProfileSwitcherSheet visible={open} onClose={() => setOpen(false)} session={resolved} />
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.xs,
  },
  fallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
