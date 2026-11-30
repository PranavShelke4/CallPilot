import { useEffect, useState, type ComponentType } from 'react'
import type { StealthInfo } from '@shared/stealth'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { bridge } from '../lib/bridge'

type ToggleProps = {
  id: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}

/** Stealth mode, its lock during live sessions, and a warning on Windows builds without support. */
export function StealthSettings({
  settings,
  update,
  Toggle
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
  Toggle: ComponentType<ToggleProps>
}) {
  const [info, setInfo] = useState<StealthInfo | null>(null)

  useEffect(() => {
    const refresh = () =>
      void bridge()
        .invoke('stealth:getInfo')
        .then(setInfo)
        .catch(() => {})
    refresh()
    const offs = [
      bridge().on('overlay:statusChanged', refresh),
      bridge().on('settings:changed', refresh)
    ]
    return () => offs.forEach((off) => off())
  }, [])

  const locked = !!info?.sessionLive && !(settings?.stealthUnlocked ?? false)
  const unsupported = info?.captureExclusion === 'black-box' || info?.captureExclusion === 'unknown'

  return (
    <>
      <div className="mt-3 flex items-start justify-between gap-6">
        <label htmlFor="stealth-mode" className="text-sm">
          <span className="font-medium">Stealth mode</span>
          <span className="mt-0.5 block text-neutral-500">
            Hide the overlay from screen sharing, recordings and screenshots. You still see it on
            your own screen.
          </span>
          {locked && (
            <span className="mt-1 block text-amber-700">
              Locked on while listening. Allow it below to turn it off during a session.
            </span>
          )}
        </label>
        <Toggle
          id="stealth-mode"
          checked={(settings?.stealthMode ?? false) || locked}
          disabled={!settings || locked}
          onChange={(stealthMode) => void update({ stealthMode })}
        />
      </div>
      <div className="mt-3 flex items-start justify-between gap-6">
        <label htmlFor="stealth-unlock" className="text-sm">
          <span className="font-medium">Allow turning stealth off during a session</span>
          <span className="mt-0.5 block text-neutral-500">
            Off (recommended): stealth stays on whenever CallPilot is listening.
          </span>
        </label>
        <Toggle
          id="stealth-unlock"
          checked={settings?.stealthUnlocked ?? false}
          disabled={!settings}
          onChange={(stealthUnlocked) => void update({ stealthUnlocked })}
        />
      </div>
      {unsupported && (
        <p role="alert" className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {info?.captureExclusion === 'black-box'
            ? `This Windows build (${info.windowsBuild}) is older than Windows 10 version 2004 (build 19041). Stealth isn't supported: the overlay shows as a black box in screen shares and recordings. Update Windows to hide it completely.`
            : "CallPilot couldn't read your Windows version, so stealth may not work. Check it with the Stealth test tab."}
        </p>
      )}
    </>
  )
}
