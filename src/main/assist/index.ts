/**
 * Assist (Ctrl+Enter / Ask box): answers from the last ~60 s of transcript with the
 * provider, model and answer settings chosen in Settings, streamed to the overlay.
 *
 * The question detector watches Them's speech and reports questions as they're asked
 * (`assist:questionDetected`); Assist answers the latest one if it's recent.
 */
import { broadcast } from '../ipc/streams'
import { mark } from '../latency'
import { ASSIST_WINDOW_SECONDS, type AssistEvent, type DetectedQuestion } from '@shared/assist'
import { IpcChannels } from '@shared/ipc'
import { assist, cancelAssist, completeLlm, LlmError } from '../llm'
import { createLogger } from '../logger'
import { getSettings } from '../settings'
import { getTranscriptSnapshot, onTranscriptUpdate } from '../stt'
import { getOverlayWindow, sendToOverlay, showOverlay } from '../windows'
import { profileText, retrieve, wholeDocuments } from '../rag'
import { currentSession, recordAnswer, recordTranscriptUpdate } from '../sessions'
import { AUTO_ANSWER_INTERVAL_MS, autoAnswerDecision, RateLimiter } from './autoAnswer'
import { clearPendingAttachments, takePendingAttachments } from '../attachments'
import { ACTION_TEMPLATES, customActionTemplate, screenshotTemplate } from '../llm/promptBuilder'
import { captureScreenshot } from '../screenshot'
import { AssistController } from './controller'
import {
  buildStage2Messages,
  parseStage2Response,
  QuestionDetector,
  STAGE2_SYSTEM,
  type Stage2Check
} from './questionDetector'

const log = createLogger('assist')

let lastDetected: DetectedQuestion | null = null
const autoLimiter = new RateLimiter(AUTO_ANSWER_INTERVAL_MS)
let noKeyLogged = false

/** Stage 2: the selected provider's fast model judges an unclear utterance. */
const stage2: Stage2Check = async (utterance, context, signal) => {
  try {
    const reply = await completeLlm({
      system: STAGE2_SYSTEM,
      messages: buildStage2Messages(utterance, context),
      maxTokens: 200,
      timeoutMs: 6000,
      signal
    })
    noKeyLogged = false
    return parseStage2Response(reply)
  } catch (error) {
    // No LLM key: unclear utterances are skipped (logged once, not per utterance).
    if (error instanceof LlmError && error.kind === 'auth') {
      if (!noKeyLogged) log.info(`Question check skipped: ${error.message}`)
      noKeyLogged = true
      return { isQuestion: false, cleanedQuestion: '' }
    }
    throw error
  }
}

const detector = new QuestionDetector({
  options: () => {
    const s = getSettings()
    return { language: s.transcriptionLanguage, ignoreSmallTalk: s.ignoreSmallTalk }
  },
  emit: (question) => {
    mark('question_detected', currentSession().id)
    lastDetected = question
    log.info(`Question detected (${question.source})`)
    sendToOverlay(IpcChannels.events.AssistQuestionDetected, question)
    // Auto Answer: answer right away (this cancels any answer still streaming). Within 5 s
    // of the last auto answer it's skipped, and the question stays as an "Answer this" chip.
    const decision = autoAnswerDecision(getSettings().autoAnswer, autoLimiter)
    if (decision === 'answer') runAssist(question.question, 'auto')
    else if (decision === 'rate-limited') log.info('Auto Answer skipped: rate limit (one per 5 s)')
  },
  stage2,
  log
})
onTranscriptUpdate((update) => {
  if (update.type === 'upsert' && update.segment.isFinal && update.segment.speaker === 'them') {
    mark('question_final', currentSession().id)
  }
  detector.onUpdate(update)
  recordTranscriptUpdate(update)
})

/** Latency marks for an answer: started, first token, done (src/main/latency.ts). */
const awaitingFirstToken = new Set<string>()
function markAnswer(event: AssistEvent): void {
  const session = currentSession().id
  if (event.type === 'started') {
    mark('answer_started', session, event.entry.id)
    awaitingFirstToken.add(event.entry.id)
  } else if (event.type === 'delta' && awaitingFirstToken.delete(event.id)) {
    mark('first_token', session, event.id)
  } else if (event.type === 'state' && ['done', 'cancelled', 'error'].includes(event.state)) {
    awaitingFirstToken.delete(event.id)
    mark('answer_done', session, event.id)
  }
}

/** Saves a finished answer to the session history (best effort). */
function saveAnswer(id: string): void {
  // The controller is created below; this runs later, on answer events.
  const entry = controller.history().find((e) => e.id === id)
  if (!entry) return
  const usage = controller.usageFor(id)
  void recordAnswer({
    id,
    question: entry.question ?? entry.action ?? '',
    answer: entry.text,
    model: usage?.model ?? '',
    tokensIn: usage?.inputTokens ?? 0,
    tokensOut: usage?.outputTokens ?? 0,
    createdAt: entry.createdAt
  })
}

/** The latest detected question, if it was asked within the Assist window. */
function recentDetectedQuestion(): string | null {
  if (!lastDetected) return null
  return Date.now() - lastDetected.detectedAt <= ASSIST_WINDOW_SECONDS * 1000
    ? lastDetected.question
    : null
}

let busyListener: (busy: boolean) => void = () => {}

/** Called when an answer starts or the last running one ends (for the status dot). */
export function setAssistBusyListener(listener: (busy: boolean) => void): void {
  busyListener = listener
}

const controller = new AssistController({
  stream: (req) => assist(req),
  cancel: () => cancelAssist(),
  transcript: () => getTranscriptSnapshot().segments,
  settings: () => {
    const s = getSettings()
    const session = currentSession()
    return {
      mode: s.sessionMode,
      answer: { format: s.answerFormat, length: s.answerLength, tone: s.answerTone },
      language: s.transcriptionLanguage,
      codingMode: { enabled: s.codingMode, language: s.codingLanguage },
      session: { company: session.company, role: session.role },
      profile: profileText(),
      // Used when document search can't run (no embedding key): documents whole, capped.
      docs: wholeDocuments()
    }
  },
  emit: (event) => {
    if (event.type === 'state' && event.state === 'error') log.warn(`Answer failed: ${event.error}`)
    if (event.type === 'state' && event.state === 'done') saveAnswer(event.id)
    markAnswer(event)
    broadcast('assist', event)
  },
  detectedQuestion: recentDetectedQuestion,
  retrieve: (query) => retrieve(query),
  onBusyChange: (busy) => busyListener(busy)
})

/** Starts an answer and makes sure the overlay is visible to show it. */
/**
 * Starts an answer and makes sure the overlay is visible to show it. `source` says where a
 * given question came from: typed ('ask'), a clicked detected question, or Auto Answer.
 */
export function runAssist(question?: string, source?: 'ask' | 'detected' | 'auto'): string {
  if (!getOverlayWindow()?.isVisible()) showOverlay()
  // Files dropped on the overlay go with the next request the user starts (not auto answers).
  const attachments = source === 'auto' ? undefined : takePendingAttachments()
  const id = controller.run({ question, source, attachments })
  log.info(question ? `Answering a question (${source ?? 'ask'})` : 'Assist')
  return id
}

/**
 * Runs a quick action by id. The built-in "Ask…" focuses the overlay's Ask box instead.
 * Returns the new answer's id, or null if nothing was answered.
 */
export function runQuickAction(id: string): string | null {
  const action = getSettings().quickActions.find((a) => a.id === id)
  if (!action) return null
  if (!getOverlayWindow()?.isVisible()) showOverlay()
  if (action.builtin === 'ask') {
    sendToOverlay(IpcChannels.events.OverlayFocusAsk, {})
    return null
  }
  const template = action.builtin ? ACTION_TEMPLATES[action.builtin] : customActionTemplate(action)
  log.info(`Quick action: ${action.builtin ?? 'custom'}`)
  return controller.runAction(template, takePendingAttachments())
}

/** Screenshot and ask (Ctrl+Shift+S): capture, then answer with the mode's screenshot prompt. */
export async function runScreenshot(): Promise<string | null> {
  const screenshot = await captureScreenshot()
  if (!screenshot) return null
  if (!getOverlayWindow()?.isVisible()) showOverlay()
  const template = screenshotTemplate(getSettings().sessionMode)
  return controller.runAction(template, [screenshot, ...takePendingAttachments()], 'screenshot')
}

export function regenerateAnswer(id: string, adjust?: 'shorter' | 'longer'): string | null {
  return controller.regenerate(id, adjust)
}

export function stopAnswer(): void {
  controller.stop()
}

export function getAnswerHistory() {
  return controller.history()
}

export function resetAnswers(): void {
  lastDetected = null
  clearPendingAttachments()
  autoLimiter.reset()
  controller.reset()
}
