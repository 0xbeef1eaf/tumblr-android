import { Dimensions } from 'react-native';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { zustandStorage } from '@/lib/storage';
import { layout } from '@/ui/theme';

export type GridColumns = 2 | 3;

/** Posts kept loaded ahead of the one shown in the full-screen viewer. */
export const FEED_BUFFER_OPTIONS = [10, 20, 40, 80] as const;
export type FeedBuffer = (typeof FEED_BUFFER_OPTIONS)[number];

/** How many of your most recent likes the For You local picks learn from. */
export const LIKES_HISTORY_OPTIONS = [60, 200, 500, 1000] as const;
export type LikesHistory = (typeof LIKES_HISTORY_OPTIONS)[number];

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

export interface SettingsState extends Settings {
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
  reset: () => void;
}

export const SETTINGS_STORE_KEY = 'tumblr-gallery.settings';

/** DESIGN §3.8: 2 columns on phones < 600 dp, 3 otherwise. */
export function defaultColumns(windowWidth: number): GridColumns {
  return windowWidth < layout.wideBreakpoint ? 2 : 3;
}

export function defaultSettings(windowWidth = Dimensions.get('window').width): Settings {
  return {
    columns: defaultColumns(windowWidth),
    showBlogName: true,
    safeMode: true,
    autoplayGifsOnCellular: true,
    autoplayVideo: false,
    dashboardBuffer: 20,
    forYouBuffer: 40,
    hideSeenPosts: false,
    forYouLocalPicks: true,
    forYouLikesHistory: 200,
  };
}

function pickSettings(state: Settings): Settings {
  return {
    columns: state.columns,
    showBlogName: state.showBlogName,
    safeMode: state.safeMode,
    autoplayGifsOnCellular: state.autoplayGifsOnCellular,
    autoplayVideo: state.autoplayVideo,
    dashboardBuffer: state.dashboardBuffer,
    forYouBuffer: state.forYouBuffer,
    hideSeenPosts: state.hideSeenPosts,
    forYouLocalPicks: state.forYouLocalPicks,
    forYouLikesHistory: state.forYouLikesHistory,
  };
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      ...defaultSettings(),
      setColumns: (columns) => set({ columns }),
      setShowBlogName: (showBlogName) => set({ showBlogName }),
      setSafeMode: (safeMode) => set({ safeMode }),
      setAutoplayGifsOnCellular: (autoplayGifsOnCellular) => set({ autoplayGifsOnCellular }),
      setAutoplayVideo: (autoplayVideo) => set({ autoplayVideo }),
      setDashboardBuffer: (dashboardBuffer) => set({ dashboardBuffer }),
      setForYouBuffer: (forYouBuffer) => set({ forYouBuffer }),
      setHideSeenPosts: (hideSeenPosts) => set({ hideSeenPosts }),
      setForYouLocalPicks: (forYouLocalPicks) => set({ forYouLocalPicks }),
      setForYouLikesHistory: (forYouLikesHistory) => set({ forYouLikesHistory }),
      reset: () => set(defaultSettings()),
    }),
    {
      name: SETTINGS_STORE_KEY,
      version: 1,
      storage: createJSONStorage(() => zustandStorage),
      partialize: (state: SettingsState): Settings => pickSettings(state),
    },
  ),
);

/** Convenience selector hook: `const columns = useSetting('columns')`. */
export function useSetting<K extends keyof Settings>(key: K): Settings[K] {
  return useSettingsStore((state) => state[key]);
}
