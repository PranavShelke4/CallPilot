import { useEffect, useState } from 'react'
import type { DebugRecordingResult } from '@shared/audio'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { bridge } from '../lib/bridge'

interface Mic {
  deviceId: string
  label: string
}

function useMicrophones(): Mic[] {
  const [mics, setMics] = useState<Mic[]>([])
  useEffect(() => {
    const load = () =>
      void navigator.mediaDevices
        .enumerateDevices()
        .then((devices) =>
          setMics(
            devices
              .filter(
                (d) =>
                  d.kind === 'audioinput' &&
                  d.deviceId &&
                  d.deviceId !== 'default' &&
                  d.deviceId !== 'communications'
              )
              .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${i + 1}` }))
          )
        )
        .catch(() => setMics([]))
    load()
    navigator.mediaDevices.addEventListener('devicechange', load)
    return () => navigator.mediaDevices.removeEventListener('devicechange', load)
  }, [])
  return mics
}

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

export function AudioSection({
  settings,
  update,
  Toggle
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
  Toggle: (props: {
    id: string
    checked: boolean
    disabled: boolean
    onChange: (checked: boolean) => void
  }) => React.JSX.Element
}) {
  const mics = useMicrophones()
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<DebugRecordingResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const selected = settings?.micDeviceId ?? ''
  const selectedMissing = selected !== '' && !mics.some((m) => m.deviceId === selected)

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      setSaved(await bridge().invoke('audio:saveDebugRecording'))
    } catch (e) {
      setError(message(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-neutral-700">Audio</h2>

      <div className="mt-3 flex items-start justify-between gap-6">
        <label htmlFor="capture-mic" className="text-sm">
          <span className="font-medium">Capture my mic</span>
          <span className="mt-0.5 block text-neutral-500">
            Transcribe what you say as &ldquo;Me&rdquo;, separately from the meeting audio
            (&ldquo;Them&rdquo;). Use headphones, or the meeting audio from your speakers can be
            picked up by the mic too.
          </span>
        </label>
        <Toggle
          id="capture-mic"
          checked={settings?.captureMic ?? false}
          disabled={!settings}
          onChange={(captureMic) => void update({ captureMic })}
        />
      </div>

      <div className="mt-3 flex items-center justify-between gap-6 text-sm">
        <label htmlFor="mic-device" className="font-medium">
          Microphone
        </label>
        <select
          id="mic-device"
          value={selected}
          disabled={!settings || !settings.captureMic}
          onChange={(e) => void update({ micDeviceId: e.target.value || null })}
          className="max-w-64 min-w-0 flex-1 truncate rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm disabled:opacity-50"
        >
          <option value="">Windows default</option>
          {mics.map((m) => (
            <option key={m.deviceId} value={m.deviceId}>
              {m.label}
            </option>
          ))}
          {selectedMissing && (
            <option value={selected}>Disconnected microphone (uses default)</option>
          )}
        </select>
      </div>

      <div className="mt-5 border-t border-neutral-100 pt-4">
        <div className="flex items-start justify-between gap-6">
          <label htmlFor="audio-debug" className="text-sm">
            <span className="font-medium">Keep the last 30 s of audio (debugging)</span>
            <span className="mt-0.5 block text-neutral-500">
              Holds the most recent 30 seconds of each stream in memory so you can save them to WAV
              files in the logs folder. Nothing is written unless you save.
            </span>
          </label>
          <Toggle
            id="audio-debug"
            checked={settings?.audioDebugBuffer ?? false}
            disabled={!settings}
            onChange={(audioDebugBuffer) => {
              setSaved(null)
              void update({ audioDebugBuffer })
            }}
          />
        </div>
        {settings?.audioDebugBuffer && (
          <div className="mt-3">
            <button
              type="button"
              disabled={saving}
              onClick={() => void save()}
              className="rounded-md border border-neutral-300 px-3 py-1 text-xs font-medium hover:bg-neutral-100 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save last 30 s'}
            </button>
            {saved && (
              <ul className="mt-2 space-y-0.5 text-xs text-neutral-600">
                {saved.files.length === 0 && <li>Nothing captured yet. Start listening first.</li>}
                {saved.files.map((f) => (
                  <li key={f.path} className="truncate font-mono" title={f.path}>
                    {f.source === 'system' ? 'Them' : 'Me'} ({f.seconds}s): {f.path}
                  </li>
                ))}
              </ul>
            )}
            {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
          </div>
        )}
      </div>
    </section>
  )
}
