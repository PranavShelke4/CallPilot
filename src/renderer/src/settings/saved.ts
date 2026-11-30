/**
 * The Settings window's "Saved" toast. Settings and shortcut changes show it on their own
 * (settings:changed / shortcuts:changed); other saves (API keys, documents) call notifySaved().
 */
export const SAVED_EVENT = 'callpilot:saved'

export function notifySaved(text = 'Saved'): void {
  window.dispatchEvent(new CustomEvent<string>(SAVED_EVENT, { detail: text }))
}
