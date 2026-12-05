/**
 * Term chips and the clipboard helper (src/shared/terms.ts).
 *
 * - While Them speaks, terms in their segments (partials and finals) are tracked against the
 *   effective vocabulary and the chips pushed to the overlay (`terms:changed`) when they change.
 * - `explainTerm` answers a chip click / hover or an "Explain?" chip (fast lane, cached).
 * - The clipboard helper (Settings, off by default) polls the clipboard only while it is on and
 *   sends short copied text to the overlay (`terms:clipboard`); nothing leaves the machine unless
 *   the user clicks "Explain?".
 */
import { clipboard } from 'electron'
import { IpcChannels } from '@shared/ipc'
import { SESSION_MODE_LABELS } from '@shared/answers'
import { TermTracker, type TermChip, type TermExplanation } from '@shared/terms'
import { completeLlm } from '../llm'
import { createLogger } from '../logger'
import { profileText } from '../rag'
import { currentSession } from '../sessions'
import { getSettings, onSettingsChanged } from '../settings'
import { effectiveVocabulary, onTranscriptUpdate } from '../stt'
import { getOverlayWindow, sendToOverlay } from '../windows'
import { ClipboardWatcher, TermExplainer } from './explainer'

const log = createLogger('terms')

const tracker = new TermTracker()

function pushChips(): void {
  sendToOverlay(IpcChannels.events.TermsChanged, { chips: tracker.chips() })
}

onTranscriptUpdate((update) => {
  if (update.type === 'reset') {
    tracker.reset()
    pushChips()
  } else if (update.type === 'remove') {
    if (tracker.remove(update.id)) pushChips()
  } else if (update.segment.speaker === 'them') {
    const { id, text, end } = update.segment
    if (tracker.update(id, text, end || Date.now(), effectiveVocabulary())) pushChips()
  }
})

export function getTermChips(): TermChip[] {
  return tracker.chips()
}

const explainer = new TermExplainer({
  complete: (request) => completeLlm(request),
  context: () => {
    const session = currentSession()
    return {
      profile: session.resumeText || profileText(),
      company: session.company,
      role: session.role,
      mode: SESSION_MODE_LABELS[getSettings().sessionMode]
    }
  }
})

/** A chip's term (with the sentence it was heard in) or copied text. */
export function explainTerm(term: string, context?: string): Promise<TermExplanation> {
  return explainer.explain(term, context).catch((error: unknown) => {
    log.warn(`Explain failed: ${error instanceof Error ? error.message : String(error)}`)
    throw error
  })
}

/** A new session: no chips, and explanations are asked again (the profile may differ). */
export function resetTerms(): void {
  tracker.reset()
  explainer.reset()
  pushChips()
}

// --- Clipboard helper ---

/** What CallPilot itself last wrote (Copy answer): not offered back. */
let ownCopy: string | null = null

export function writeClipboardText(text: string): Promise<void> {
  ownCopy = text
  return clipboard.writeText(text)
}

const watcher = new ClipboardWatcher({
  read: () => clipboard.readText(),
  isOwnCopy: (text) => text === ownCopy,
  canOffer: () => {
    const win = getOverlayWindow()
    return !!win && !win.isDestroyed() && win.isVisible()
  },
  onCopy: (text) => sendToOverlay(IpcChannels.events.TermsClipboard, { text, at: Date.now() })
})

function applyClipboardHelper(on: boolean): void {
  if (on === watcher.running) return
  if (on) watcher.start()
  else watcher.stop()
  log.info(`Clipboard helper ${on ? 'on' : 'off'}`)
}

/** Starts the clipboard helper if it's on, and follows the setting. */
export function initTerms(): void {
  applyClipboardHelper(getSettings().clipboardHelper)
  onSettingsChanged((next, previous) => {
    if (next.clipboardHelper !== previous.clipboardHelper)
      applyClipboardHelper(next.clipboardHelper)
  })
}
