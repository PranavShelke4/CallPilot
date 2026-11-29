/** Shared, serialisable types used across main, preload and renderer. */

export type Platform = 'win32' | 'darwin' | 'linux' | 'other'

export interface AppInfo {
  name: string
  platform: Platform
}

/** What the assistant is doing right now. Drives the overlay's status dot. */
export type OverlayStatus = 'idle' | 'listening' | 'thinking'

/** User settings persisted by the main process (electron-store). */
export interface AppSettings {
  /** Exclude the overlay from screen share, recordings and screenshots. */
  stealthMode: boolean
}

/** Partial update to AppSettings. Keys left out (or undefined) are unchanged. */
export type AppSettingsPatch = { [K in keyof AppSettings]?: AppSettings[K] | undefined }

export const DEFAULT_SETTINGS: AppSettings = {
  stealthMode: true
}
