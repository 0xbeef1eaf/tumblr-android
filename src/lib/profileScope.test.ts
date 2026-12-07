import {
  GUEST_PROFILE_SCOPE,
  getActiveProfileScope,
  setActiveProfileScope,
  subscribeProfileScope,
} from './profileScope';

afterEach(() => {
  setActiveProfileScope(null);
});

describe('profileScope', () => {
  it('defaults to guest and normalises nullish/blank values to guest', () => {
    expect(getActiveProfileScope()).toBe(GUEST_PROFILE_SCOPE);
    setActiveProfileScope('   ');
    expect(getActiveProfileScope()).toBe(GUEST_PROFILE_SCOPE);
    setActiveProfileScope('t:123');
    expect(getActiveProfileScope()).toBe('t:123');
    setActiveProfileScope(undefined);
    expect(getActiveProfileScope()).toBe(GUEST_PROFILE_SCOPE);
  });

  it('trims scope ids and avoids duplicate notifications when unchanged', () => {
    const listener = jest.fn();
    const unsubscribe = subscribeProfileScope(listener);

    setActiveProfileScope('  profile-a  ');
    setActiveProfileScope('profile-a');
    setActiveProfileScope('');
    setActiveProfileScope(null);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenNthCalledWith(1, 'profile-a');
    expect(listener).toHaveBeenNthCalledWith(2, GUEST_PROFILE_SCOPE);

    unsubscribe();
    setActiveProfileScope('profile-b');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
