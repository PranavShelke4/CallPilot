import { useEffect, useState } from 'react'
import {
  HINGLISH,
  HINGLISH_SUPPORT,
  STT_PROVIDER_INFO,
  STT_PROVIDERS,
  type SttProviderId,
  type SttTestProgress,
  type SttTestResult
} from '@shared/stt'
import { TRANSCRIPTION_LANGUAGES } from '@shared/transcript'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { bridge } from '../lib/bridge'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

const ms = (v: number | null) => (v === null ? '-' : `${v} ms`)

/** Records 10 s from the mic with the selected provider and shows the text and latency. */
function TranscriptionTest({ provider }: { provider: string }) {
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<SttTestProgress | null>(null)
  const [result, setResult] = useState<SttTestResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => bridge().on('stt:testProgress', setProgress), [])

  const run = async () => {
    setRunning(true)
    setError(null)
    setResult(null)
    setProgress(null)
    try {
      setResult(await bridge().invoke('stt:runTest'))
    } catch (e) {
      setError(message(e))
    } finally {
      setRunning(false)
    }
  }

  const remaining = progress
    ? Math.max(0, Math.ceil((progress.totalMs - progress.elapsedMs) / 1000))
    : 10

  return (
    <div className="mt-4 border-t border-glass-border pt-4">
      <div className="flex items-center justify-between gap-4">
        <span className="text-sm">
          <span className="font-medium">Test transcription</span>
          <span className="mt-0.5 block text-xs text-muted">
            Records 10 seconds from your microphone with {provider}. Say a sentence or two.
          </span>
        </span>
        <button
          type="button"
          disabled={running}
          onClick={() => void run()}
          className="shrink-0 rounded-md border border-glass-border px-3 py-1 text-xs font-medium hover:bg-hover disabled:opacity-50"
        >
          {running ? `Recording… ${remaining}s` : 'Test transcription'}
        </button>
      </div>
      {running && (
        <p className="mt-2 min-h-5 rounded-md bg-glass px-2.5 py-1.5 text-xs text-muted italic">
          {progress?.text || 'Listening…'}
        </p>
      )}
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
      {result && (
        <div className="mt-2 rounded-md bg-glass px-3 py-2 text-xs">
          <p className={result.transcript ? 'text-fg' : 'text-subtle italic'}>
            {result.transcript || '(nothing recognised)'}
          </p>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-muted">
            <dt>Connected in</dt>
            <dd>{ms(result.connectMs)}</dd>
            <dt>Partial latency</dt>
            <dd>
              {ms(result.partialLatencyMs)} ({result.partials} partials)
            </dd>
            <dt>Final latency</dt>
            <dd>
              {ms(result.finalLatencyMs)} ({result.finals} finals)
            </dd>
            <dt>Audio sent</dt>
            <dd>{result.seconds}s</dd>
          </dl>
          {result.error && <p className="mt-2 text-danger">{result.error}</p>}
        </div>
      )}
    </div>
  )
}

/** Speech-to-text provider, language, vocabulary, and a live test. */
export function TranscriptionSection({
  settings,
  update
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
}) {
  const providerId: SttProviderId = settings?.sttProvider ?? 'deepgram'
  const providerLabel = STT_PROVIDER_INFO[providerId].label
  const [keyMissing, setKeyMissing] = useState(false)

  useEffect(() => {
    void bridge()
      .invoke('keys:has', { provider: STT_PROVIDER_INFO[providerId].key })
      .then((status) => setKeyMissing(!status.hasKey))
      .catch(() => setKeyMissing(false))
  }, [providerId])

  const saved = settings?.vocabulary.join('\n') ?? ''
  const [draft, setDraft] = useState(saved)
  // When the saved vocabulary changes (first load, or saved elsewhere), show it.
  const [shown, setShown] = useState(saved)
  if (saved !== shown) {
    setShown(saved)
    setDraft(saved)
  }

  const saveVocabulary = () => {
    const vocabulary = draft
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 200)
    if (settings && vocabulary.join('\n') !== settings.vocabulary.join('\n')) {
      void update({ vocabulary })
    }
  }

  return (
    <section className="rounded-card border border-glass-border bg-surface p-5">
      <h2 className="text-sm font-semibold text-fg">Transcription</h2>
      <p className="mt-1 text-xs text-muted">
        Only speech is sent; silence is skipped. Switching providers takes effect immediately, even
        while listening.
      </p>

      <div className="mt-3 flex items-center justify-between gap-6 text-sm">
        <label htmlFor="stt-provider" className="font-medium">
          Provider
        </label>
        <select
          id="stt-provider"
          value={providerId}
          disabled={!settings}
          onChange={(e) => void update({ sttProvider: e.target.value as SttProviderId })}
          className="rounded-md border border-glass-border bg-surface px-2 py-1 text-sm disabled:opacity-50"
        >
          {STT_PROVIDERS.map((id) => (
            <option key={id} value={id}>
              {STT_PROVIDER_INFO[id].label} ({STT_PROVIDER_INFO[id].model})
            </option>
          ))}
        </select>
      </div>
      {keyMissing && (
        <p className="mt-1.5 text-right text-xs text-warning">
          No {providerLabel} key saved: add one under API keys.
        </p>
      )}

      <div className="mt-3 flex items-center justify-between gap-6 text-sm">
        <label htmlFor="stt-language" className="font-medium">
          Language
        </label>
        <select
          id="stt-language"
          value={settings?.transcriptionLanguage ?? 'en'}
          disabled={!settings}
          onChange={(e) => void update({ transcriptionLanguage: e.target.value })}
          className="rounded-md border border-glass-border bg-surface px-2 py-1 text-sm disabled:opacity-50"
        >
          {TRANSCRIPTION_LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
      </div>

      {settings?.transcriptionLanguage === HINGLISH && (
        <div className="mt-3 text-sm">
          <div className="flex items-center justify-between gap-6">
            <label htmlFor="stt-hinglish" className="font-medium">
              Hinglish provider
            </label>
            <select
              id="stt-hinglish"
              value={settings.hinglishProvider}
              onChange={(e) => void update({ hinglishProvider: e.target.value as SttProviderId })}
              className="rounded-md border border-glass-border bg-surface px-2 py-1 text-sm"
            >
              {[...STT_PROVIDERS]
                .sort((a, b) => HINGLISH_SUPPORT[a].rank - HINGLISH_SUPPORT[b].rank)
                .map((id) => (
                  <option key={id} value={id}>
                    {STT_PROVIDER_INFO[id].label}
                  </option>
                ))}
            </select>
          </div>
          <span className="mt-0.5 block text-right text-xs text-muted">
            {HINGLISH_SUPPORT[settings.hinglishProvider].note}. Used instead of the provider above
            while the language is Hinglish.
          </span>
        </div>
      )}

      <div className="mt-3 text-sm">
        <label htmlFor="stt-vocabulary" className="font-medium">
          Vocabulary
        </label>
        <span className="mt-0.5 block text-xs text-muted">
          Names, companies and jargon to recognise better, one per line (up to 100 are used).
        </span>
        <textarea
          id="stt-vocabulary"
          value={draft}
          disabled={!settings}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={saveVocabulary}
          rows={4}
          spellCheck={false}
          placeholder={'Acme Corp\nPriya Raman\nKubernetes'}
          className="mt-1.5 w-full rounded-md border border-glass-border px-2.5 py-1.5 font-mono text-xs focus:border-subtle focus:outline-none disabled:opacity-50"
        />
      </div>

      <TranscriptionTest provider={providerLabel} />
    </section>
  )
}
