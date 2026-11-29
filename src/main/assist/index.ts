/**
 * Assist (Ctrl+Enter / Ask box): answers from the last ~60 s of transcript with the
 * provider, model and answer settings chosen in Settings, streamed to the overlay.
 *
 * The question detector watches Them's speech and reports questions as they're asked
 * (`assist:questionDetected`); Assist answers the latest one if it's recent.
 */
import { ASSIST_WINDOW_SECONDS, type DetectedQuestion } from '@shared/assist'
import { IpcChannels } from '@shared/ipc'
import { assist, cancelAssist, completeLlm, LlmError } from '../llm'
import { createLogger } from '../logger'
import { getSettings } from '../settings'
import { getTranscriptSnapshot, onTranscriptUpdate } from '../stt'
import { getOverlayWindow, sendToOverlay, showOverlay } from '../windows'
import { AUTO_ANSWER_INTERVAL_MS, autoAnswerDecision, RateLimiter } from './autoAnswer'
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
onTranscriptUpdate((update) => detector.onUpdate(update))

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
    return {
      mode: s.sessionMode,
      answer: { format: s.answerFormat, length: s.answerLength, tone: s.answerTone },
      language: s.transcriptionLanguage
    }
  },
  emit: (event) => {
    if (event.type === 'state' && event.state === 'error') log.warn(`Answer failed: ${event.error}`)
    sendToOverlay(IpcChannels.events.AssistEvent, event)
  },
  detectedQuestion: recentDetectedQuestion,
  onBusyChange: (busy) => busyListener(busy)
})

/** Starts an answer and makes sure the overlay is visible to show it. */
/**
 * Starts an answer and makes sure the overlay is visible to show it. `source` says where a
 * given question came from: typed ('ask'), a clicked detected question, or Auto Answer.
 */
export function runAssist(question?: string, source?: 'ask' | 'detected' | 'auto'): string {
  if (!getOverlayWindow()?.isVisible()) showOverlay()
  const id = controller.run({ question, source })
  log.info(question ? `Answering a question (${source ?? 'ask'})` : 'Assist')
  return id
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
  autoLimiter.reset()
  controller.reset()
}
