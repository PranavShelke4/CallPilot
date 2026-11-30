/**
 * Applies the theme and the overlay font size to a page: sets `data-theme` on <html> (dark or
 * light; "system" follows the OS live) and `--cp-font-scale`, which every `text-*` token
 * multiplies by.
 */
import { useEffect } from 'react'
import { fontScale, type ThemeName, type ThemeSetting } from '@shared/tokens'

export function resolveTheme(setting: ThemeSetting, prefersLight: boolean): ThemeName {
  if (setting === 'system') return prefersLight ? 'light' : 'dark'
  return setting
}

export function applyAppearance(
  setting: ThemeSetting,
  fontSizePx: number,
  root: HTMLElement = document.documentElement
): () => void {
  const media = window.matchMedia('(prefers-color-scheme: light)')
  const apply = () => {
    root.dataset['theme'] = resolveTheme(setting, media.matches)
  }
  apply()
  root.style.setProperty('--cp-font-scale', String(fontScale(fontSizePx)))
  if (setting !== 'system') return () => {}
  media.addEventListener('change', apply)
  return () => media.removeEventListener('change', apply)
}

/** React hook form of applyAppearance. */
export function useAppearance(setting: ThemeSetting | undefined, fontSizePx: number | undefined) {
  useEffect(() => {
    if (!setting) return
    return applyAppearance(setting, fontSizePx ?? 14)
  }, [setting, fontSizePx])
}
