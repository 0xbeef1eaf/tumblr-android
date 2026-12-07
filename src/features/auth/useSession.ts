import { sessionController } from './sessionController';
import {
  useAuthStore,
  type SessionStatus,
  type SessionUser,
  type TumblrProfile,
} from './authStore';

export interface Session {
  status: SessionStatus;
  user: SessionUser | null;
  profiles: TumblrProfile[];
  activeProfileId: string | null;
  signIn: () => Promise<void>;
  addProfile: () => Promise<void>;
  switchProfile: (profileId: string) => Promise<void>;
  switchToGuest: () => Promise<void>;
  signOut: (profileId?: string) => Promise<void>;
  signOutAll: () => Promise<void>;
}

const signIn = () => sessionController.signIn();
const addProfile = () => sessionController.addProfile();
const switchProfile = (profileId: string) => sessionController.switchProfile(profileId);
const switchToGuest = () => sessionController.switchToGuest();
const signOut = (profileId?: string) => sessionController.signOut(profileId);
const signOutAll = () => sessionController.signOutAll();

/**
 * Current session and saved Tumblr profiles. `status` is `loading` while `useAuthBootstrap`
 * restores tokens, then `guest` or `signedIn`.
 */
export function useSession(): Session {
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const profiles = useAuthStore((s) => s.profiles);
  const activeProfileId = useAuthStore((s) => s.activeProfileId);
  return {
    status,
    user,
    profiles,
    activeProfileId,
    signIn,
    addProfile,
    switchProfile,
    switchToGuest,
    signOut,
    signOutAll,
  };
}
