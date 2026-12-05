import { useEffect, useState } from 'react'
import type { ContextState } from '@shared/context'
import type { AppSettings } from '@shared/types'
import { bridge } from '../lib/bridge'

/** The Context pack and pin state, live (the tab and the pinned chip). */
export function useContextState(): ContextState | null {
  const [state, setState] = useState<ContextState | null>(null)
  useEffect(() => {
    const load = () =>
      void bridge()
        .invoke('context:get')
        .then(setState)
        .catch(() => {})
    load()
    const offChanged = bridge().on('context:changed', setState)
    // A new session has its own pack (empty until the tab is opened).
    const offSession = bridge().on('session:started', load)
    return () => {
      offChanged()
      offSession()
    }
  }, [])
  return state
}

/** Settings, live (settings:changed). */
export function useOverlaySettings(): AppSettings | null {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('settings:get')
      .then(setSettings)
      .catch(() => {})
    return bridge().on('settings:changed', setSettings)
  }, [])
  return settings
}
