/** The part of `Storage` the drafts need, so tests can pass a fake. */
export interface DraftStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = 'claude-team:draft:';

/** The browser's localStorage, or undefined where there is none (tests, a locked-down browser). */
export function browserStore(): DraftStore | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** The unsent text kept for `key` (a channel, or a channel and a candidate tab); '' when there is none. */
export function loadDraft(store: DraftStore | undefined, key: string | undefined): string {
  if (!store || !key) return '';
  try {
    return store.getItem(PREFIX + key) ?? '';
  } catch {
    return '';
  }
}

/** Keeps `text` as the draft for `key`; an empty text removes it. A storage that refuses is ignored. */
export function saveDraft(store: DraftStore | undefined, key: string | undefined, text: string): void {
  if (!store || !key) return;
  try {
    if (text === '') store.removeItem(PREFIX + key);
    else store.setItem(PREFIX + key, text);
  } catch {
    // Quota or private mode: typing still works, the draft is just not kept.
  }
}
