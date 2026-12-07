import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import {
  GUEST_PROFILE_SCOPE,
  getActiveProfileScope,
  subscribeProfileScope,
} from '@/lib/profileScope';
import { zustandStorage } from '@/lib/storage';

export type SearchEntryType = 'tag' | 'blog';

export interface SearchHistoryEntry {
  type: SearchEntryType;
  value: string;
  /** Unix milliseconds of the last use. */
  at: number;
}

export interface SearchHistoryState {
  entries: SearchHistoryEntry[];
  entriesByScope: Record<string, SearchHistoryEntry[]>;
  /** Adds (or moves to the front) a search; dedupes by type + case-insensitive value. */
  add: (type: SearchEntryType, value: string) => void;
  remove: (type: SearchEntryType, value: string) => void;
  clear: () => void;
  clearProfile: (profileId: string) => void;
  migrateLegacyToProfile: (profileId: string) => void;
}

export const SEARCH_HISTORY_KEY = 'tumblr-gallery.search-history';
export const MAX_HISTORY = 20;

export function sameEntry(
  entry: Pick<SearchHistoryEntry, 'type' | 'value'>,
  type: SearchEntryType,
  value: string,
): boolean {
  return entry.type === type && entry.value.toLowerCase() === value.toLowerCase();
}

export const useSearchHistoryStore = create<SearchHistoryState>()(
  persist(
    (set) => ({
      entries: [],
      entriesByScope: {},
      add: (type, rawValue) => {
        const value = rawValue.trim();
        if (!value) return;
        const scope = getActiveProfileScope();
        set((state) => {
          const current = state.entriesByScope[scope] ?? [];
          const nextEntries = [
            { type, value, at: Date.now() },
            ...current.filter((entry) => !sameEntry(entry, type, value)),
          ].slice(0, MAX_HISTORY);
          return {
            entriesByScope: { ...state.entriesByScope, [scope]: nextEntries },
            entries: nextEntries,
          };
        });
      },
      remove: (type, value) => {
        const scope = getActiveProfileScope();
        set((state) => {
          const current = state.entriesByScope[scope] ?? [];
          const nextEntries = current.filter((e) => !sameEntry(e, type, value));
          return {
            entriesByScope: { ...state.entriesByScope, [scope]: nextEntries },
            entries: nextEntries,
          };
        });
      },
      clear: () => {
        const scope = getActiveProfileScope();
        set((state) => {
          const nextByScope = { ...state.entriesByScope };
          delete nextByScope[scope];
          return { entriesByScope: nextByScope, entries: [] };
        });
      },
      clearProfile: (profileId) => {
        const target = profileId.trim() || GUEST_PROFILE_SCOPE;
        set((state) => {
          if (!(target in state.entriesByScope)) return state;
          const nextByScope = { ...state.entriesByScope };
          delete nextByScope[target];
          const active = getActiveProfileScope();
          return {
            entriesByScope: nextByScope,
            entries: nextByScope[active] ?? [],
          };
        });
      },
      migrateLegacyToProfile: (profileId) => {
        const target = profileId.trim();
        if (!target || target === GUEST_PROFILE_SCOPE) return;
        set((state) => {
          const legacy = state.entriesByScope[GUEST_PROFILE_SCOPE];
          if (!legacy || legacy.length === 0) return state;
          const existing = state.entriesByScope[target];
          if (existing && existing.length > 0) return state;
          const nextByScope = { ...state.entriesByScope, [target]: legacy };
          delete nextByScope[GUEST_PROFILE_SCOPE];
          const active = getActiveProfileScope();
          return {
            entriesByScope: nextByScope,
            entries: nextByScope[active] ?? [],
          };
        });
      },
    }),
    {
      name: SEARCH_HISTORY_KEY,
      version: 2,
      storage: createJSONStorage(() => zustandStorage),
      partialize: (state) => ({ entriesByScope: state.entriesByScope }),
      migrate: (persistedState: unknown, version: number) => {
        const raw = (persistedState ?? {}) as {
          entries?: SearchHistoryEntry[];
          entriesByScope?: Record<string, SearchHistoryEntry[]>;
        };
        if (version < 2) {
          const legacy = Array.isArray(raw.entries) ? raw.entries : [];
          return {
            entriesByScope: legacy.length > 0 ? { [GUEST_PROFILE_SCOPE]: legacy } : {},
          };
        }
        return { entriesByScope: raw.entriesByScope ?? {} };
      },
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<SearchHistoryState> | undefined;
        const entriesByScope = persisted?.entriesByScope ?? {};
        const scope = getActiveProfileScope();
        return {
          ...currentState,
          entriesByScope,
          entries: entriesByScope[scope] ?? [],
        };
      },
    },
  ),
);

subscribeProfileScope((scope) => {
  useSearchHistoryStore.setState((state) => ({
    entries: state.entriesByScope[scope] ?? [],
  }));
});
