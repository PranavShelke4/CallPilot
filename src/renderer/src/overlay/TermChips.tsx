import { useCallback, useEffect, useRef, useState } from 'react'
import { CLIPBOARD_CHIP_MS, type TermChip, type TermExplanation } from '@shared/terms'
import { Spinner } from '@ui'
import { bridge } from '../lib/bridge'
import { useTermsStore } from '../stores/terms'
import { mergeTerms } from './termList'

/** Hovering a chip this long explains it (a quick pass over the row doesn't). */
const HOVER_MS = 450

type Explained =
  | { state: 'loading' }
  | { state: 'done'; value: TermExplanation }
  | { state: 'error'; message: string }

interface Open {
  term: string
  context?: string | undefined
  /** Clicked (stays until closed) rather than hovered (goes when the pointer leaves). */
  pinned: boolean
}

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

/**
 * Under the answer: term chips (technical terms, names and acronyms Them said, then terms in the
 * answer). Hover or click one → 1–2 lines on what it is and how it relates to the user's
 * experience. With the clipboard helper on, copying a word shows "Explain?" here for 4 s.
 */
export function TermChips() {
  const [chips, setChips] = useState<TermChip[]>([])
  const answerTerms = useTermsStore((s) => s.answerTerms)
  const [explained, setExplained] = useState<Record<string, Explained>>({})
  const [open, setOpen] = useState<Open | null>(null)
  const [copied, setCopied] = useState<{ text: string; at: number } | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // A hovered explanation closes shortly after the pointer leaves the chip, so it can move
  // onto the explanation (which pins it).
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearTimers = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    if (closeTimer.current) clearTimeout(closeTimer.current)
  }

  useEffect(() => {
    void bridge()
      .invoke('terms:get')
      .then((r) => setChips(r.chips))
      .catch(() => {})
    const offChips = bridge().on('terms:changed', (r) => setChips(r.chips))
    const offCopy = bridge().on('terms:clipboard', setCopied)
    // A new session: explanations may use another profile.
    const offSession = bridge().on('session:started', () => {
      explainedRef.current = {}
      setExplained({})
      setOpen(null)
    })
    return () => {
      offChips()
      offCopy()
      offSession()
    }
  }, [])

  // The "Explain?" chip goes after 4 s.
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), CLIPBOARD_CHIP_MS)
    return () => clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current)
      if (closeTimer.current) clearTimeout(closeTimer.current)
    },
    []
  )

  // The source of truth for explain() (state mirrors it for rendering).
  const explainedRef = useRef<Record<string, Explained>>({})
  const explain = useCallback((term: string, context?: string) => {
    const key = term.toLowerCase()
    const current = explainedRef.current[key]
    if (current && current.state !== 'error') return
    const set = (value: Explained) => {
      explainedRef.current = { ...explainedRef.current, [key]: value }
      setExplained(explainedRef.current)
    }
    set({ state: 'loading' })
    bridge()
      .invoke('terms:explain', context ? { term, context } : { term })
      .then((value) => set({ state: 'done', value }))
      .catch((e: unknown) => set({ state: 'error', message: message(e) }))
  }, [])

  const show = (next: Open) => {
    setOpen(next)
    explain(next.term, next.context)
  }

  const terms = mergeTerms(chips, answerTerms)
  if (terms.length === 0 && !copied && !open) return null
  const current = open ? explained[open.term.toLowerCase()] : undefined

  return (
    <div className="flex shrink-0 flex-col gap-1.5">
      {open && (
        <div
          role="status"
          aria-live="polite"
          className="relative rounded-lg border border-sky-300/20 bg-sky-400/10 px-3 py-2 pr-7 text-[12px] leading-snug text-neutral-100"
          onMouseEnter={() => {
            clearTimers()
            setOpen((o) => (o ? { ...o, pinned: true } : o))
          }}
        >
          <span className="font-semibold text-sky-200">{open.term}</span>
          {!current || current.state === 'loading' ? (
            <span className="ml-2 inline-flex items-center gap-1.5 text-neutral-400">
              <Spinner size={12} /> Explaining…
            </span>
          ) : current.state === 'error' ? (
            <span className="ml-2 text-red-300">
              {current.message}{' '}
              <button
                type="button"
                className="no-drag underline hover:text-red-200"
                onClick={() => explain(open.term, open.context)}
              >
                Retry
              </button>
            </span>
          ) : (
            <>
              <span className="ml-1.5">{current.value.explanation}</span>
              {current.value.relation && (
                <span className="mt-1 block text-emerald-200/90">↳ {current.value.relation}</span>
              )}
            </>
          )}
          <button
            type="button"
            aria-label="Close explanation"
            onClick={() => setOpen(null)}
            className="no-drag absolute top-1.5 right-2 text-neutral-400 hover:text-neutral-100"
          >
            ×
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1" aria-label="Terms to explain">
        {copied && (
          <button
            type="button"
            title={`Explain “${copied.text}”`}
            onClick={() => {
              setCopied(null)
              show({ term: copied.text, pinned: true })
            }}
            className="no-drag animate-pulse rounded-pill bg-amber-400/20 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-400/30"
          >
            Explain{' '}
            <span className="font-normal">
              “{copied.text.length > 24 ? `${copied.text.slice(0, 23)}…` : copied.text}”
            </span>
            ?
          </button>
        )}
        {terms.map(({ term, context, fromAnswer }) => {
          const active = open?.term.toLowerCase() === term.toLowerCase()
          return (
            <button
              key={term}
              type="button"
              aria-pressed={active}
              title={fromAnswer ? `${term} (in the answer)` : `${term}: hover or click to explain`}
              onMouseEnter={() => {
                if (open?.pinned) return
                clearTimers()
                hoverTimer.current = setTimeout(
                  () => show({ term, context, pinned: false }),
                  HOVER_MS
                )
              }}
              onMouseLeave={() => {
                clearTimers()
                closeTimer.current = setTimeout(
                  () => setOpen((o) => (o && !o.pinned ? null : o)),
                  250
                )
              }}
              onClick={() => {
                clearTimers()
                if (active && open?.pinned) setOpen(null)
                else show({ term, context, pinned: true })
              }}
              className={`no-drag rounded-pill px-2 py-0.5 text-[11px] ${
                active
                  ? 'bg-sky-400/35 text-sky-50'
                  : fromAnswer
                    ? 'bg-white/5 text-neutral-300 hover:bg-white/10'
                    : 'bg-sky-400/15 text-sky-200 hover:bg-sky-400/25'
              }`}
            >
              {term}
            </button>
          )
        })}
      </div>
    </div>
  )
}
