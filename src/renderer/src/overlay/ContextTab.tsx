import { useEffect, useState, type ReactNode } from 'react'
import type { SessionMode } from '@shared/answers'
import {
  companyText,
  contextLabels,
  personText,
  roleMapText,
  storyText,
  STRENGTH_LABELS,
  type ContextState,
  type Strength
} from '@shared/context'
import { Spinner } from '@ui'
import { bridge } from '../lib/bridge'
import { CopyButton } from './answer/CopyButton'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

const STRENGTH_STYLE: Record<Strength, string> = {
  strong: 'bg-emerald-400/15 text-emerald-200',
  partial: 'bg-amber-400/15 text-amber-200',
  gap: 'bg-red-400/15 text-red-200'
}

function Section({
  title,
  copy,
  children
}: {
  title: string
  copy?: string | undefined
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <h3 className="text-[11px] font-semibold tracking-wide text-neutral-400 uppercase">
          {title}
        </h3>
        {copy && <CopyButton text={copy} label="Copy all" />}
      </div>
      {children}
    </section>
  )
}

/** A row with its own copy button. */
function Item({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="group flex items-start gap-2 rounded-md px-2 py-1 hover:bg-white/5">
      <div className="min-w-0 flex-1">{children}</div>
      <CopyButton text={text} className="shrink-0 opacity-60 group-hover:opacity-100" />
    </div>
  )
}

/**
 * The Context tab (answer panel): company brief, people briefs, role map (requirement ↔ my
 * evidence), story bank and questions to ask them, made once for the session. Every item can be
 * copied; clicking a story pins it to the next answer.
 */
export function ContextTab({ mode, state }: { mode: SessionMode; state: ContextState | null }) {
  const [error, setError] = useState<string | null>(null)
  const labels = contextLabels(mode)

  // First open: make the pack (main does it once per session).
  const status = state?.status
  useEffect(() => {
    if (status !== 'empty') return
    void bridge()
      .invoke('context:generate', {})
      .catch((e: unknown) => setError(message(e)))
  }, [status])

  const pin = (id: string | null) => {
    setError(null)
    bridge()
      .invoke('context:pinStory', { id })
      .catch((e: unknown) => setError(message(e)))
  }
  const refresh = () => {
    setError(null)
    bridge()
      .invoke('context:generate', { force: true })
      .catch((e: unknown) => setError(message(e)))
  }

  const pack = state?.pack ?? null
  const loading = !state || state.status === 'loading' || state.status === 'empty'

  if (!pack) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-neutral-400">
        {loading ? (
          <>
            <Spinner size={16} />
            <p>Preparing the context pack from the session plan, resume and documents…</p>
          </>
        ) : (
          <>
            <p className="text-neutral-300">{state.error ?? 'No context pack yet.'}</p>
            {state.hasInputs && (
              <button
                type="button"
                onClick={refresh}
                className="no-drag rounded-md bg-white/10 px-3 py-1 text-neutral-100 hover:bg-white/15"
              >
                Try again
              </button>
            )}
          </>
        )}
        {error && <p className="text-red-300">{error}</p>}
      </div>
    )
  }

  const pinned = state?.pinnedStoryId ?? null
  return (
    <div
      className="overlay-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1 text-[13px] leading-snug text-neutral-100"
      role="region"
      aria-label="Context"
    >
      <div className="flex items-center gap-2 text-[11px] text-neutral-500">
        {state?.status === 'loading' ? (
          <span className="inline-flex items-center gap-1.5">
            <Spinner size={12} /> Refreshing…
          </span>
        ) : (
          <span>
            Made by AI from your session plan, resume and documents. Check before you rely on it.
          </span>
        )}
        <button
          type="button"
          onClick={refresh}
          disabled={state?.status === 'loading'}
          className="no-drag ml-auto rounded px-1.5 py-0.5 hover:bg-white/10 hover:text-neutral-200 disabled:opacity-40"
        >
          Refresh
        </button>
      </div>
      {(error || state?.error) && <p className="text-xs text-red-300">{error ?? state?.error}</p>}

      {(pack.company.summary || pack.company.points.length > 0) && (
        <Section title={labels.company} copy={companyText(pack.company)}>
          <Item text={[pack.company.name, pack.company.summary].filter(Boolean).join(': ')}>
            {pack.company.name && <span className="font-semibold">{pack.company.name}. </span>}
            {pack.company.summary}
          </Item>
          {pack.company.points.map((p) => (
            <Item key={p} text={p}>
              <span className="text-neutral-300">• {p}</span>
            </Item>
          ))}
        </Section>
      )}

      {pack.people.length > 0 && (
        <Section title={labels.people}>
          {pack.people.map((person) => (
            <Item key={person.name} text={personText(person)}>
              <span className="font-semibold">{person.name}</span>
              {person.brief && <span className="text-neutral-300">: {person.brief}</span>}
              {person.tips.length > 0 && (
                <ul className="mt-0.5 text-neutral-300">
                  {person.tips.map((t) => (
                    <li key={t}>• {t}</li>
                  ))}
                </ul>
              )}
            </Item>
          ))}
        </Section>
      )}

      {pack.roleMap.length > 0 && (
        <Section title={labels.roleMap} copy={pack.roleMap.map(roleMapText).join('\n')}>
          {pack.roleMap.map((row) => (
            <Item key={row.requirement} text={roleMapText(row)}>
              <div className="flex items-baseline gap-2">
                <span className="font-medium">{row.requirement}</span>
                <span
                  className={`shrink-0 rounded-pill px-1.5 text-[10px] ${STRENGTH_STYLE[row.strength]}`}
                >
                  {STRENGTH_LABELS[row.strength]}
                </span>
              </div>
              <p className="text-neutral-300">↔ {row.evidence}</p>
            </Item>
          ))}
        </Section>
      )}

      {pack.stories.length > 0 && (
        <Section title={labels.stories}>
          <p className="-mt-1 text-[11px] text-neutral-500">
            Click a story to pin it to the next answer.
          </p>
          {pack.stories.map((story) => {
            const isPinned = pinned === story.id
            return (
              <div
                key={story.id}
                role="button"
                tabIndex={0}
                aria-pressed={isPinned}
                title={
                  isPinned
                    ? 'Pinned: the next answer uses it. Click to unpin.'
                    : 'Pin to the next answer'
                }
                onClick={() => pin(isPinned ? null : story.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    pin(isPinned ? null : story.id)
                  }
                }}
                className={`no-drag cursor-pointer rounded-lg border px-2.5 py-2 ${
                  isPinned
                    ? 'border-sky-300/50 bg-sky-400/10'
                    : 'border-white/10 hover:border-white/20 hover:bg-white/5'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{story.title}</span>
                  {isPinned && (
                    <span className="rounded-pill bg-sky-400/20 px-1.5 text-[10px] text-sky-100">
                      📌 Next answer
                    </span>
                  )}
                  <span className="ml-auto" onClick={(e) => e.stopPropagation()}>
                    <CopyButton text={storyText(story)} />
                  </span>
                </div>
                <p className="mt-0.5 text-neutral-300">
                  <span className="text-neutral-500">S </span>
                  {story.situation} <span className="text-neutral-500">A </span>
                  {story.action} <span className="text-neutral-500">R </span>
                  {story.result}
                </p>
                {story.tags.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {story.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded-pill bg-white/5 px-1.5 text-[10px] text-neutral-400"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </Section>
      )}

      {pack.questions.length > 0 && (
        <Section title={labels.questions} copy={pack.questions.map((q) => `- ${q}`).join('\n')}>
          {pack.questions.map((q) => (
            <Item key={q} text={q}>
              <span>{q}</span>
            </Item>
          ))}
        </Section>
      )}
    </div>
  )
}

/** Under the answer while a story is pinned: which one, and × to unpin. */
export function PinnedStoryChip({ state }: { state: ContextState | null }) {
  const id = state?.pinnedStoryId
  const story = id ? state?.pack?.stories.find((s) => s.id === id) : undefined
  if (!story) return null
  return (
    <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-sky-200">
      <span aria-hidden>📌</span>
      <span className="truncate">Next answer uses: {story.title}</span>
      <button
        type="button"
        aria-label="Unpin story"
        onClick={() => void bridge().invoke('context:pinStory', { id: null })}
        className="no-drag rounded px-1 text-neutral-400 hover:bg-white/10 hover:text-neutral-100"
      >
        ×
      </button>
    </div>
  )
}
