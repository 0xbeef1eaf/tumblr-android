import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Icon, Pressable, Text, type IconName } from '@/ui/primitives';
import { radius, spacing, useTheme } from '@/ui/theme';

import { ProfileSwitcherSheet } from './ProfileSwitcherSheet';
import { SignInButton } from './SignInButton';
import { useSession } from './useSession';

export interface SignInPromptProps {
  icon?: IconName;
  title: string;
  body: string;
}

/** Centered "sign in to use this" panel for guest mode (offers profile switching when saved). */
export function SignInPrompt({ icon = 'person-circle-outline', title, body }: SignInPromptProps) {
  const { colors } = useTheme();
  const { profiles = [] } = useSession();
  const [switcherOpen, setSwitcherOpen] = useState(false);

  return (
    <View style={styles.root} testID="sign-in-prompt">
      <Icon name={icon} size={56} tone="textSecondary" />
      <Text variant="heading" align="center">
        {title}
      </Text>
      <Text variant="body" tone="secondary" align="center">
        {body}
      </Text>
      <SignInButton />
      {profiles.length > 0 ? (
        <>
          <Pressable
            onPress={() => setSwitcherOpen(true)}
            accessibilityLabel="Switch profile"
            testID="sign-in-prompt-switch"
            style={[styles.switchButton, { borderColor: colors.border }]}
          >
            <Text variant="bodyStrong" tone="accent">
              Switch profile
            </Text>
          </Pressable>
          <ProfileSwitcherSheet visible={switcherOpen} onClose={() => setSwitcherOpen(false)} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.md,
  },
  switchButton: {
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
