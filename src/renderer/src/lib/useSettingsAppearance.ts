import { useEffect, useState } from 'react'
import type { AppSettings } from '@shared/types'
import { useAppearance } from '@ui'
import { bridge } from './bridge'

/** Applies the theme, overlay font size and opacity settings to this window, live. */
export function useSettingsAppearance(): void {
  const [settings, setSettings] = useState<Pick<
    AppSettings,
    'theme' | 'overlayFontSize' | 'overlayOpacity'
  > | null>(null)
  useEffect(() => {
    let alive = true
    void bridge()
      .invoke('settings:get')
      .then((s) => alive && setSettings(s))
      .catch(() => {})
    const off = bridge().on('settings:changed', (s) => setSettings(s))
    return () => {
      alive = false
      off()
    }
  }, [])
  useAppearance(settings?.theme, settings?.overlayFontSize, settings?.overlayOpacity)
}
