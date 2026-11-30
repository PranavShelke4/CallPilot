import { useEffect, useState } from 'react'
import {
  effectiveModel,
  LLM_CONFIG,
  LLM_PROVIDERS,
  type LlmProviderId,
  type LlmUsageEntry
} from '@shared/llmModels'
import {
  ANSWER_FORMAT_LABELS,
  ANSWER_FORMATS,
  ANSWER_LENGTHS,
  ANSWER_TONES,
  SESSION_MODE_LABELS,
  SESSION_MODES
} from '@shared/answers'
import { CODING_LANGUAGE_LABELS, CODING_LANGUAGES, type CodingLanguage } from '@shared/coding'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { OVERLAY_FONT_SIZE } from '@shared/tokens'
import { bridge } from '../lib/bridge'

const fmt = (n: number) => n.toLocaleString()
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

type ChoiceKey = 'sessionMode' | 'answerFormat' | 'answerLength' | 'answerTone'

const CHOICES: { key: ChoiceKey; label: string; options: { value: string; label: string }[] }[] = [
  {
    key: 'sessionMode',
    label: 'Session mode',
    options: SESSION_MODES.map((v) => ({ value: v, label: SESSION_MODE_LABELS[v] }))
  },
  {
    key: 'answerFormat',
    label: 'Format',
    options: ANSWER_FORMATS.map((v) => ({ value: v, label: ANSWER_FORMAT_LABELS[v] }))
  },
  {
    key: 'answerLength',
    label: 'Length',
    options: ANSWER_LENGTHS.map((v) => ({ value: v, label: capitalize(v) }))
  },
  {
    key: 'answerTone',
    label: 'Tone',
    options: ANSWER_TONES.map((v) => ({ value: v, label: capitalize(v) }))
  }
]

/** Tokens used by answers in this session (refreshes when opened or on demand). */
function SessionUsage() {
  const [usage, setUsage] = useState<LlmUsageEntry[] | null>(null)
  const refresh = () =>
    void bridge()
      .invoke('llm:getUsage')
      .then(setUsage)
      .catch(() => setUsage([]))
  useEffect(refresh, [])

  const total = (usage ?? []).reduce(
    (acc, u) => ({ input: acc.input + u.inputTokens, output: acc.output + u.outputTokens }),
    { input: 0, output: 0 }
  )
  const estimated = usage?.some((u) => u.estimated) ?? false

  return (
    <div className="mt-4 flex items-center justify-between gap-4 border-t border-neutral-100 pt-4 text-sm">
      <span>
        <span className="font-medium">This session</span>
        <span className="mt-0.5 block text-xs text-neutral-500">
          {usage === null
            ? 'Loading…'
            : usage.length === 0
              ? 'No answers yet.'
              : `${usage.length} request${usage.length === 1 ? '' : 's'} · ${fmt(total.input)} tokens in · ${fmt(total.output)} out${estimated ? ' (some estimated)' : ''}`}
        </span>
      </span>
      <button
        type="button"
        onClick={refresh}
        className="shrink-0 rounded-md border border-neutral-300 px-3 py-1 text-xs font-medium hover:bg-neutral-100"
      >
        Refresh
      </button>
    </div>
  )
}

/** LLM provider and model for answers. */
export function AnswersSection({
  settings,
  update
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
}) {
  const provider: LlmProviderId = settings?.llmProvider ?? 'anthropic'
  const config = LLM_CONFIG[provider]
  const model = effectiveModel(provider, settings?.llmModel ?? '')
  const [keyMissing, setKeyMissing] = useState(false)
  const [live, setLive] = useState<{ provider: LlmProviderId; models: string[] } | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    void bridge()
      .invoke('keys:has', { provider })
      .then((status) => setKeyMissing(!status.hasKey))
      .catch(() => setKeyMissing(false))
  }, [provider])

  const changeProvider = (next: LlmProviderId) => {
    setListError(null)
    void update({ llmProvider: next, llmModel: '' })
  }

  const loadAll = async () => {
    setLoading(true)
    setListError(null)
    try {
      const result = await bridge().invoke('llm:listModels', { provider })
      if (result.ok) setLive({ provider, models: result.models })
      else setListError(result.error)
    } finally {
      setLoading(false)
    }
  }

  const known = new Set(config.models.map((m) => m.id))
  const extra = [
    ...(live?.provider === provider ? live.models : []),
    ...(known.has(model) ? [] : [model])
  ].filter((id, i, all) => !known.has(id) && all.indexOf(id) === i)
  const unknownSelected = !known.has(model)

  return (
    <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-neutral-700">Answers</h2>
      <p className="mt-1 text-xs text-neutral-500">
        The model that writes answers. If you attach a screenshot and the model can&apos;t read
        images, {config.label}&apos;s vision model ({config.visionModel}) is used for that answer.
      </p>

      <div className="mt-3 flex items-center justify-between gap-6 text-sm">
        <label htmlFor="llm-provider" className="font-medium">
          Provider
        </label>
        <select
          id="llm-provider"
          value={provider}
          disabled={!settings}
          onChange={(e) => changeProvider(e.target.value as LlmProviderId)}
          className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm disabled:opacity-50"
        >
          {LLM_PROVIDERS.map((id) => (
            <option key={id} value={id}>
              {LLM_CONFIG[id].label}
            </option>
          ))}
        </select>
      </div>
      {keyMissing && (
        <p className="mt-1.5 text-right text-xs text-amber-700">
          No {config.label} key saved: add one under API keys.
        </p>
      )}

      <div className="mt-3 flex items-center justify-between gap-6 text-sm">
        <label htmlFor="llm-model" className="font-medium">
          Model
        </label>
        <select
          id="llm-model"
          value={model}
          disabled={!settings}
          onChange={(e) =>
            void update({ llmModel: e.target.value === config.defaultModel ? '' : e.target.value })
          }
          className="max-w-72 rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm disabled:opacity-50"
        >
          {config.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
              {m.note ? ` · ${m.note}` : ''}
            </option>
          ))}
          {extra.length > 0 && (
            <optgroup label="Other models from the API">
              {extra.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>
      <div className="mt-1.5 flex items-center justify-end gap-3 text-xs">
        {listError && <span className="text-red-700">{listError}</span>}
        <button
          type="button"
          disabled={loading || keyMissing}
          onClick={() => void loadAll()}
          className="text-neutral-500 underline-offset-2 hover:underline disabled:opacity-50"
        >
          {loading ? 'Loading…' : 'Show all models from the API'}
        </button>
      </div>
      {unknownSelected && (
        <p className="mt-1.5 text-xs text-neutral-500">
          {model} isn&apos;t in CallPilot&apos;s model list, so it&apos;s treated as text-only.
        </p>
      )}

      <div className="mt-3 flex items-center justify-between gap-6 text-sm">
        <label htmlFor="overlay-font-size" className="font-medium">
          Overlay text size
        </label>
        <span className="flex items-center gap-2">
          <input
            id="overlay-font-size"
            type="range"
            min={OVERLAY_FONT_SIZE.min}
            max={OVERLAY_FONT_SIZE.max}
            step={1}
            value={settings?.overlayFontSize ?? OVERLAY_FONT_SIZE.default}
            disabled={!settings}
            onChange={(e) => void update({ overlayFontSize: Number(e.target.value) })}
          />
          <span className="w-10 text-right text-neutral-600 tabular-nums">
            {settings?.overlayFontSize ?? OVERLAY_FONT_SIZE.default}px
          </span>
        </span>
      </div>
      {CHOICES.map((choice) => (
        <div key={choice.key} className="mt-3 flex items-center justify-between gap-6 text-sm">
          <label htmlFor={`answer-${choice.key}`} className="font-medium">
            {choice.label}
          </label>
          <select
            id={`answer-${choice.key}`}
            value={settings?.[choice.key] ?? ''}
            disabled={!settings}
            onChange={(e) => void update({ [choice.key]: e.target.value } as AppSettingsPatch)}
            className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm disabled:opacity-50"
          >
            {choice.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      ))}

      <label className="mt-4 flex items-start justify-between gap-6 text-sm">
        <span>
          <span className="font-medium">Coding mode</span>
          <span className="mt-0.5 block text-xs text-neutral-500">
            Coding questions and screenshots get the problem in one line, the approach, code,
            complexity, two edge cases and what to say while coding. System design questions also
            get a diagram. Also in the overlay header (&ldquo;Code&rdquo;).
          </span>
        </span>
        <input
          type="checkbox"
          checked={settings?.codingMode ?? false}
          disabled={!settings}
          onChange={(e) => void update({ codingMode: e.target.checked })}
          className="mt-1 h-4 w-4 accent-neutral-900"
        />
      </label>
      <div className="mt-3 flex items-center justify-between gap-6 text-sm">
        <label htmlFor="coding-language" className="font-medium">
          Code language
        </label>
        <select
          id="coding-language"
          value={settings?.codingLanguage ?? 'python'}
          disabled={!settings}
          onChange={(e) => void update({ codingLanguage: e.target.value as CodingLanguage })}
          className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm disabled:opacity-50"
        >
          {CODING_LANGUAGES.map((id) => (
            <option key={id} value={id}>
              {CODING_LANGUAGE_LABELS[id]}
            </option>
          ))}
        </select>
      </div>

      <label className="mt-4 flex items-start justify-between gap-6 text-sm">
        <span>
          <span className="font-medium">Auto Answer</span>
          <span className="mt-0.5 block text-xs text-neutral-500">
            Answer each detected question automatically (at most one every 5 seconds). When off,
            detected questions show in the overlay with &ldquo;Answer this&rdquo;. Also in the
            overlay header (&ldquo;Auto&rdquo;).
          </span>
        </span>
        <input
          type="checkbox"
          checked={settings?.autoAnswer ?? false}
          disabled={!settings}
          onChange={(e) => void update({ autoAnswer: e.target.checked })}
          className="mt-1 h-4 w-4 accent-neutral-900"
        />
      </label>

      <label className="mt-4 flex items-start justify-between gap-6 text-sm">
        <span>
          <span className="font-medium">Ignore small talk</span>
          <span className="mt-0.5 block text-xs text-neutral-500">
            Don&apos;t treat greetings and call checks (&ldquo;How are you?&rdquo;, &ldquo;Can you
            hear me?&rdquo;) as questions to answer.
          </span>
        </span>
        <input
          type="checkbox"
          checked={settings?.ignoreSmallTalk ?? true}
          disabled={!settings}
          onChange={(e) => void update({ ignoreSmallTalk: e.target.checked })}
          className="mt-1 h-4 w-4 accent-neutral-900"
        />
      </label>

      <SessionUsage />
    </section>
  )
}
