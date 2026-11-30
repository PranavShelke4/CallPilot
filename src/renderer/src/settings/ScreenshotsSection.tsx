import { useState } from 'react'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { bridge } from '../lib/bridge'

function Row({
  label,
  help,
  checked,
  disabled,
  onChange
}: {
  label: string
  help: string
  checked: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <label className="mt-3 flex items-start justify-between gap-6 text-sm">
      <span>
        <span className="font-medium">{label}</span>
        <span className="mt-0.5 block text-xs text-neutral-500">{help}</span>
      </span>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-4 w-4 accent-neutral-900"
      />
    </label>
  )
}

/** Screenshot and ask (Ctrl+Shift+S) options. */
export function ScreenshotsSection({
  settings,
  update
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
}) {
  const [error, setError] = useState<string | null>(null)
  return (
    <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-neutral-700">Screenshots</h2>
      <p className="mt-1 text-xs text-neutral-500">
        Screenshot and ask captures the display the overlay is on and sends it to the vision model.
        The overlay itself is left out of the picture.
      </p>
      <Row
        label="Select an area first"
        help="Drag a rectangle after the shortcut; Esc (or a click) takes the whole screen."
        checked={settings?.screenshotSelectRegion ?? true}
        disabled={!settings}
        onChange={(screenshotSelectRegion) => void update({ screenshotSelectRegion })}
      />
      <Row
        label="Save screenshots"
        help="Off: screenshots stay in memory and are gone when the session ends. On: they're also saved as JPEG files."
        checked={settings?.saveScreenshots ?? false}
        disabled={!settings}
        onChange={(saveScreenshots) => void update({ saveScreenshots })}
      />
      <div className="mt-2 flex items-center justify-end gap-3">
        {error && <span className="text-xs text-red-600">{error}</span>}
        <button
          type="button"
          onClick={() =>
            void bridge()
              .invoke('screenshot:openFolder')
              .then(() => setError(null))
              .catch(() => setError("Couldn't open the folder"))
          }
          className="text-xs text-neutral-500 underline-offset-2 hover:underline"
        >
          Open screenshots folder
        </button>
      </div>
    </section>
  )
}
