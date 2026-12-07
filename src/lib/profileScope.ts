/**
 * Dependency-free active profile scope bus. Allows local persistence stores (`seenStore`,
 * `searchHistoryStore`, `settingsStore`) to switch and isolate state by profile without importing
 * `features/auth`.
 */
export const GUEST_PROFILE_SCOPE = 'guest';

let activeScope = GUEST_PROFILE_SCOPE;
const listeners = new Set<(scope: string) => void>();

export function getActiveProfileScope(): string {
  return activeScope;
}

export function setActiveProfileScope(next: string | null | undefined): void {
  const trimmed = next?.trim();
  const resolved = trimmed ? trimmed : GUEST_PROFILE_SCOPE;
  if (resolved === activeScope) return;
  activeScope = resolved;
  for (const listener of [...listeners]) {
    listener(resolved);
  }
}

export function subscribeProfileScope(listener: (scope: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
