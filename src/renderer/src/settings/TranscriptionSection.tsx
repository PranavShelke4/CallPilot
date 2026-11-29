import { useState } from 'react'
import { TRANSCRIPTION_LANGUAGES } from '@shared/transcript'
import type { AppSettings, AppSettingsPatch } from '@shared/types'

/** Speech-to-text language and the vocabulary boosted as keyterms. */
export function TranscriptionSection({
  settings,
  update
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
}) {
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
    <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-neutral-700">Transcription</h2>
      <p className="mt-1 text-xs text-neutral-500">
        Uses Deepgram Nova-3 (add a Deepgram key under API keys). Only speech is sent; silence is
        skipped.
      </p>

      <div className="mt-3 flex items-center justify-between gap-6 text-sm">
        <label htmlFor="stt-language" className="font-medium">
          Language
        </label>
        <select
          id="stt-language"
          value={settings?.transcriptionLanguage ?? 'en'}
          disabled={!settings}
          onChange={(e) => void update({ transcriptionLanguage: e.target.value })}
          className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm disabled:opacity-50"
        >
          {TRANSCRIPTION_LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
      </div>

      <div className="mt-3 text-sm">
        <label htmlFor="stt-vocabulary" className="font-medium">
          Vocabulary
        </label>
        <span className="mt-0.5 block text-xs text-neutral-500">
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
          className="mt-1.5 w-full rounded-md border border-neutral-300 px-2.5 py-1.5 font-mono text-xs focus:border-neutral-500 focus:outline-none disabled:opacity-50"
        />
      </div>
    </section>
  )
}
