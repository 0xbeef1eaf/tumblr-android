import { fireEvent, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import { renderWithProviders } from '@/test/render';

import { ProfileHeaderButton } from './ProfileHeaderButton';
import { ProfileSwitcherSheet, type SwitcherSession } from './ProfileSwitcherSheet';
import { type Session } from './useSession';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockPush(...args) },
}));

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    status: 'signedIn',
    user: { name: 'alice', primaryBlog: 'aliceblog', primaryBlogUuid: 't:alice' },
    profiles: [
      {
        id: 't:alice',
        user: { name: 'alice', primaryBlog: 'aliceblog', primaryBlogUuid: 't:alice' },
      },
      {
        id: 't:bob',
        user: { name: 'bob', primaryBlog: 'bobblog', primaryBlogUuid: 't:bob' },
      },
    ],
    activeProfileId: 't:alice',
    signIn: jest.fn(async () => undefined),
    addProfile: jest.fn(async () => undefined),
    switchProfile: jest.fn(async () => undefined),
    switchToGuest: jest.fn(async () => undefined),
    signOut: jest.fn(async () => undefined),
    signOutAll: jest.fn(async () => undefined),
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('ProfileSwitcherSheet', () => {
  it('lists saved profiles, switches on tap, opens active blog, switches to guest, and adds a profile', async () => {
    const onClose = jest.fn();
    const session = makeSession();
    await renderWithProviders(
      <ProfileSwitcherSheet visible onClose={onClose} session={session as SwitcherSession} />,
    );

    expect(screen.getByTestId('profile-switcher-sheet')).toBeTruthy();
    expect(screen.getByText('aliceblog')).toBeTruthy();
    expect(screen.getByText('Active profile')).toBeTruthy();
    expect(screen.getByText('bobblog')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('profile-option-t:bob'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(session.switchProfile).toHaveBeenCalledWith('t:bob');

    await fireEvent.press(screen.getByTestId('profile-view-blog'));
    expect(mockPush).toHaveBeenCalledWith('/blog/aliceblog');

    await fireEvent.press(screen.getByTestId('profile-option-guest'));
    expect(session.switchToGuest).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId('profile-add'));
    expect(session.addProfile).toHaveBeenCalledTimes(1);
  });
});

describe('ProfileHeaderButton', () => {
  it('renders nothing for a pure guest without saved profiles', async () => {
    const session = makeSession({
      status: 'guest',
      user: null,
      profiles: [],
      activeProfileId: null,
    });
    await renderWithProviders(<ProfileHeaderButton session={session} />);
    expect(screen.queryByTestId('profile-switcher-button')).toBeNull();
  });

  it('renders for a guest with saved profiles and opens the switcher sheet', async () => {
    const session = makeSession({
      status: 'guest',
      user: null,
      activeProfileId: null,
    });
    await renderWithProviders(<ProfileHeaderButton session={session} />);
    const button = screen.getByTestId('profile-switcher-button');
    expect(button.props.accessibilityLabel).toBe('Switch profile, guest mode');
    await fireEvent.press(button);
    expect(screen.getByTestId('profile-switcher-sheet')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('profile-option-t:alice'));
    expect(session.switchProfile).toHaveBeenCalledWith('t:alice');
  });

  it('does not call router directly until View blog is pressed', async () => {
    const session = makeSession();
    await renderWithProviders(<ProfileHeaderButton session={session} />);
    await fireEvent.press(screen.getByTestId('profile-switcher-button'));
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('profile-view-blog'));
    expect(mockPush).toHaveBeenCalledWith('/blog/aliceblog');
    expect(router.push).toBeDefined();
  });
});
