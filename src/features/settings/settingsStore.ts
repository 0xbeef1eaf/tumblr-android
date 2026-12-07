import { Dimensions } from 'react-native';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import {
  GUEST_PROFILE_SCOPE,
  getActiveProfileScope,
  subscribeProfileScope,
} from '@/lib/profileScope';
import { zustandStorage } from '@/lib/storage';
import { layout } from '@/ui/theme';

export type GridColumns = 2 | 3;

/** Posts kept loaded ahead of the one shown in the full-screen viewer. */
export const FEED_BUFFER_OPTIONS = [10, 20, 40, 80] as const;
export type FeedBuffer = (typeof FEED_BUFFER_OPTIONS)[number];

/** How many of your most recent likes the For You local picks learn from. */
export const LIKES_HISTORY_OPTIONS = [60, 200, 500, 1000] as const;
export type LikesHistory = (typeof LIKES_HISTORY_OPTIONS)[number];

export const PROFILE_SETTING_KEYS = [
  'safeMode',
  'hideSeenPosts',
  'forYouLocalPicks',
  'forYouLikesHistory',
] as const;
export type ProfileSettingKey = (typeof PROFILE_SETTING_KEYS)[number];

export interface Settings {
  columns: GridColumns;
  showBlogName: boolean;
  safeMode: boolean;
  /** Off: gallery GIFs show their first frame on mobile data (`useVisibleGifs`). */
  autoplayGifsOnCellular: boolean;
  autoplayVideo: boolean;
  /** Viewer read-ahead on the Dashboard tab (`useViewerReadAhead`). */
  dashboardBuffer: FeedBuffer;
  /** Viewer read-ahead on the For You tab; its pages are thinner, so the default is larger. */
  forYouBuffer: FeedBuffer;
  /** Dashboard and For You skip media already on screen before (reblogs included). */
  hideSeenPosts: boolean;
  /** For You mixes in posts ranked on this device from your likes (`localPicks`). */
  forYouLocalPicks: boolean;
  /** Likes read for the local picks' taste profile (≈ 1 API call per 20, every 6 h). */
  forYouLikesHistory: LikesHistory;
}

export type ProfileSettings = Pick<Settings, ProfileSettingKey>;
export type GlobalSettings = Omit<Settings, ProfileSettingKey>;

export interface PersistedSettings extends GlobalSettings {
  profileSettings: Record<string, Partial<ProfileSettings>>;
}

export interface SettingsState extends Settings {
  profileSettings: Record<string, Partial<ProfileSettings>>;
  setColumns: (columns: GridColumns) => void;
  setShowBlogName: (value: boolean) => void;
  setSafeMode: (value: boolean) => void;
  setAutoplayGifsOnCellular: (value: boolean) => void;
  setAutoplayVideo: (value: boolean) => void;
  setDashboardBuffer: (value: FeedBuffer) => void;
  setForYouBuffer: (value: FeedBuffer) => void;
  setHideSeenPosts: (value: boolean) => void;
  setForYouLocalPicks: (value: boolean) => void;
  setForYouLikesHistory: (value: LikesHistory) => void;
  clearProfileSettings: (profileId: string) => void;
  migrateLegacyToProfile: (profileId: string) => void;
  reset: () => void;
}

export const SETTINGS_STORE_KEY = 'tumblr-gallery.settings';

/** DESIGN §3.8: 2 columns on phones < 600 dp, 3 otherwise. */
export function defaultColumns(windowWidth: number): GridColumns {
  return windowWidth < layout.wideBreakpoint ? 2 : 3;
}

export function defaultProfileSettings(): ProfileSettings {
  return {
    safeMode: true,
    hideSeenPosts: false,
    forYouLocalPicks: true,
    forYouLikesHistory: 200,
  };
}

export function defaultSettings(windowWidth = Dimensions.get('window').width): Settings {
  return {
    columns: defaultColumns(windowWidth),
    showBlogName: true,
    autoplayGifsOnCellular: true,
    autoplayVideo: false,
    dashboardBuffer: 20,
    forYouBuffer: 40,
    ...defaultProfileSettings(),
  };
}

function resolveProfileSettings(
  profileSettings: Record<string, Partial<ProfileSettings>>,
  scope: string,
): ProfileSettings {
  return { ...defaultProfileSettings(), ...profileSettings[scope] };
}

function pickPersistedSettings(state: SettingsState): PersistedSettings {
  return {
    columns: state.columns,
    showBlogName: state.showBlogName,
    autoplayGifsOnCellular: state.autoplayGifsOnCellular,
    autoplayVideo: state.autoplayVideo,
    dashboardBuffer: state.dashboardBuffer,
    forYouBuffer: state.forYouBuffer,
    profileSettings: state.profileSettings,
  };
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => {
      const setProfileSetting = <K extends ProfileSettingKey>(
        key: K,
        value: ProfileSettings[K],
      ) => {
        const scope = getActiveProfileScope();
        set((state) => ({
          [key]: value,
          profileSettings: {
            ...state.profileSettings,
            [scope]: {
              ...state.profileSettings[scope],
              [key]: value,
            },
          },
        }));
      };

      return {
        ...defaultSettings(),
        profileSettings: {},
        setColumns: (columns) => set({ columns }),
        setShowBlogName: (showBlogName) => set({ showBlogName }),
        setSafeMode: (safeMode) => setProfileSetting('safeMode', safeMode),
        setAutoplayGifsOnCellular: (autoplayGifsOnCellular) => set({ autoplayGifsOnCellular }),
        setAutoplayVideo: (autoplayVideo) => set({ autoplayVideo }),
        setDashboardBuffer: (dashboardBuffer) => set({ dashboardBuffer }),
        setForYouBuffer: (forYouBuffer) => set({ forYouBuffer }),
        setHideSeenPosts: (hideSeenPosts) => setProfileSetting('hideSeenPosts', hideSeenPosts),
        setForYouLocalPicks: (forYouLocalPicks) =>
          setProfileSetting('forYouLocalPicks', forYouLocalPicks),
        setForYouLikesHistory: (forYouLikesHistory) =>
          setProfileSetting('forYouLikesHistory', forYouLikesHistory),
        clearProfileSettings: (profileId) => {
          const target = profileId.trim() || GUEST_PROFILE_SCOPE;
          set((state) => {
            if (!(target in state.profileSettings)) return state;
            const nextMap = { ...state.profileSettings };
            delete nextMap[target];
            const active = getActiveProfileScope();
            return {
              profileSettings: nextMap,
              ...resolveProfileSettings(nextMap, active),
            };
          });
        },
        migrateLegacyToProfile: (profileId) => {
          const target = profileId.trim();
          if (!target || target === GUEST_PROFILE_SCOPE) return;
          set((state) => {
            const legacy = state.profileSettings[GUEST_PROFILE_SCOPE];
            if (!legacy || Object.keys(legacy).length === 0) return state;
            const existing = state.profileSettings[target];
            if (existing && Object.keys(existing).length > 0) return state;
            const nextMap = { ...state.profileSettings, [target]: { ...legacy } };
            const active = getActiveProfileScope();
            return {
              profileSettings: nextMap,
              ...resolveProfileSettings(nextMap, active),
            };
          });
        },
        reset: () => set({ ...defaultSettings(), profileSettings: {} }),
      };
    },
    {
      name: SETTINGS_STORE_KEY,
      version: 2,
      storage: createJSONStorage(() => zustandStorage),
      partialize: (state: SettingsState): PersistedSettings => pickPersistedSettings(state),
      migrate: (persistedState: unknown, version: number): PersistedSettings => {
        const raw = (persistedState ?? {}) as Record<string, unknown>;
        const defaults = defaultSettings();
        if (version < 2) {
          const legacyProfile: Partial<ProfileSettings> = {};
          for (const key of PROFILE_SETTING_KEYS) {
            if (key in raw && raw[key] !== undefined) {
              (legacyProfile as Record<string, unknown>)[key] = raw[key];
            }
          }
          return {
            columns: (raw.columns as GridColumns | undefined) ?? defaults.columns,
            showBlogName: (raw.showBlogName as boolean | undefined) ?? defaults.showBlogName,
            autoplayGifsOnCellular:
              (raw.autoplayGifsOnCellular as boolean | undefined) ??
              defaults.autoplayGifsOnCellular,
            autoplayVideo: (raw.autoplayVideo as boolean | undefined) ?? defaults.autoplayVideo,
            dashboardBuffer:
              (raw.dashboardBuffer as FeedBuffer | undefined) ?? defaults.dashboardBuffer,
            forYouBuffer: (raw.forYouBuffer as FeedBuffer | undefined) ?? defaults.forYouBuffer,
            profileSettings:
              Object.keys(legacyProfile).length > 0 ? { [GUEST_PROFILE_SCOPE]: legacyProfile } : {},
          };
        }
        return {
          columns: (raw.columns as GridColumns | undefined) ?? defaults.columns,
          showBlogName: (raw.showBlogName as boolean | undefined) ?? defaults.showBlogName,
          autoplayGifsOnCellular:
            (raw.autoplayGifsOnCellular as boolean | undefined) ?? defaults.autoplayGifsOnCellular,
          autoplayVideo: (raw.autoplayVideo as boolean | undefined) ?? defaults.autoplayVideo,
          dashboardBuffer:
            (raw.dashboardBuffer as FeedBuffer | undefined) ?? defaults.dashboardBuffer,
          forYouBuffer: (raw.forYouBuffer as FeedBuffer | undefined) ?? defaults.forYouBuffer,
          profileSettings:
            (raw.profileSettings as Record<string, Partial<ProfileSettings>> | undefined) ?? {},
        };
      },
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<PersistedSettings>;
        const defaults = defaultSettings();
        const profileSettings = persisted.profileSettings ?? {};
        const activeProfile = resolveProfileSettings(profileSettings, getActiveProfileScope());
        return {
          ...currentState,
          columns: persisted.columns ?? defaults.columns,
          showBlogName: persisted.showBlogName ?? defaults.showBlogName,
          autoplayGifsOnCellular:
            persisted.autoplayGifsOnCellular ?? defaults.autoplayGifsOnCellular,
          autoplayVideo: persisted.autoplayVideo ?? defaults.autoplayVideo,
          dashboardBuffer: persisted.dashboardBuffer ?? defaults.dashboardBuffer,
          forYouBuffer: persisted.forYouBuffer ?? defaults.forYouBuffer,
          profileSettings,
          ...activeProfile,
        };
      },
    },
  ),
);

subscribeProfileScope((scope) => {
  useSettingsStore.setState((state) => resolveProfileSettings(state.profileSettings, scope));
});

/** Convenience selector hook: `const columns = useSetting('columns')`. */
export function useSetting<K extends keyof Settings>(key: K): Settings[K] {
  return useSettingsStore((state) => state[key]);
}
