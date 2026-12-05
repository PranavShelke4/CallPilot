import { contextStoryTitles, pinnedStory, pinnedStoryUsed } from '../context'
/**
 * Assist (Ctrl+Enter / Ask box): answers from the last ~60 s of transcript with the
 * provider, model and answer settings chosen in Settings, streamed to the overlay.
 *
 * The question detector watches Them's speech and reports questions as they're asked
 * (`assist:questionDetected`); Assist answers the latest one if it's recent.
 */
import { activePlaybookInstructions } from '../playbooks'
import { resetTerms } from '../terms'
import { broadcast } from '../ipc/streams'
import { answerTimings, mark, markToEpoch } from '../latency'
import { readVoiceProfile, saveAdjustment, saveEdit, savePreferences, saveRating } from './feedback'
import { SUMMARY_SCHEMA, VoiceLearner } from './voiceProfile'
import type { VoicePreferences } from '@shared/voice'
import { isMockAnswers } from '../dev/mockAnswers'
import { turnSilenceMs } from '@shared/transcript'
import { ASSIST_WINDOW_SECONDS, type AssistEvent, type DetectedQuestion } from '@shared/assist'
import { IpcChannels } from '@shared/ipc'
import {
  assist,
  cancelAssist,
  completeLlm,
  getWarmTtft,
  LlmError,
  measureProviderTtft,
  setCostWarningListener
} from '../llm'
import { createLogger } from '../logger'
import { getSettings, updateSettings } from '../settings'
import { getTranscriptSnapshot, onTranscriptUpdate, onTurn } from '../stt'
import { getOverlayWindow, sendToOverlay, showOverlay } from '../windows'
import { profileText, retrieve, wholeDocuments } from '../rag'
import {
  currentSession,
  recordAnswer,
  recordTranscriptUpdate,
  updateAnswerLatency
} from '../sessions'
import { badgeMs, timeline } from '../speed/timeline'
import {
  fastLaneSuggestion,
  quantile,
  shouldSuggestFastLane,
  SLOW_WINDOW
} from '../speed/diagnostics'
import { AUTO_ANSWER_INTERVAL_MS, RateLimiter } from './autoAnswer'
import { clearPendingAttachments, queueAttachment, takePendingAttachments } from '../attachments'
import { ACTION_TEMPLATES, customActionTemplate, screenshotTemplate } from '../llm/promptBuilder'
import { captureScreenshot } from '../screenshot'
import { AssistController } from './controller'
import { detectCodingKind } from '@shared/coding'
import { AnswerPipeline, instantClassifier } from '../speed/answerPipeline'
import { answerBank } from '../report'
import {
  buildStage2Messages,
  parseStage2Response,
  QuestionDetector,
  STAGE2_MAX_TOKENS,
  STAGE2_SCHEMA,
  STAGE2_SYSTEM,
  type Stage2Check
} from './questionDetector'

const log = createLogger('assist')

let lastDetected: DetectedQuestion | null = null

/** Told when an answer or the detected question changes (the phone link mirrors them). */
const activityListeners = new Set<() => void>()
export function onAssistActivity(listener: () => void): () => void {
  activityListeners.add(listener)
  return () => activityListeners.delete(listener)
}
function notifyActivity(): void {
  for (const listener of activityListeners) listener()
}
const autoLimiter = new RateLimiter(AUTO_ANSWER_INTERVAL_MS)
let noKeyLogged = false

/** Stage 2: the selected provider's fast model judges an unclear utterance. */
const stage2: Stage2Check = async (utterance, context, signal) => {
  try {
    const reply = await completeLlm({
      system: STAGE2_SYSTEM,
      messages: buildStage2Messages(utterance, context),
      maxTokens: STAGE2_MAX_TOKENS,
      json: { name: 'question_check', schema: STAGE2_SCHEMA },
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
      return { isQuestion: false, type: 'other', cleanedQuestion: '', needsScreen: false }
    }
    throw error
  }
}

const detector = new QuestionDetector({
  options: () => {
    const s = getSettings()
    return {
      language: s.transcriptionLanguage,
      ignoreSmallTalk: s.ignoreSmallTalk,
      silenceMs: turnSilenceMs(s.turnSensitivity)
    }
  },
  emit: (question) => {
    mark('question_detected', currentSession().id)
    // The speed pipeline already answered (or offered) this question at the end of the turn.
    if (pipeline.handledQuestion(question.question)) {
      lastDetected = question
      return
    }
    lastDetected = question
    notifyActivity()
    log.info(`Question detected (${question.source})`)
    sendToOverlay(IpcChannels.events.AssistQuestionDetected, question)
    // Auto Answer on: the speed pipeline answers it (bank, fast lane, Deeper). Off, or within
    // 3 s of the last auto answer, the question stays as an "Answer this" chip.
    void pipeline.answerDetected(question.question, question.type)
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
onTurn((event) => {
  // The speed pipeline drafts on the eager end of turn and answers at the end (SPEC B5).
  pipeline.handle(event)
  // Flux decided Them's turn is over (eotReceivedAt is only set by turn-detecting providers;
  // other providers' utterance ends still wait for the detector's silence timer).
  if (event.type === 'end' && event.speaker === 'them' && event.eotReceivedAt !== null) {
    detector.endOfTurn()
  }
})

/** Latency marks for an answer: started, first token, done (src/main/latency.ts). */
const awaitingFirstToken = new Set<string>()
/** A turn this long before an answer is the one it answers (manual answers, the detector). */
const TURN_LINK_MS = 15_000
function markAnswer(event: AssistEvent): void {
  const session = currentSession().id
  if (event.type === 'started') {
    const { entry } = event
    mark('answer_started', session, entry.id)
    awaitingFirstToken.add(entry.id)
    timeline.start(entry.id, entry.createdAt)
    // Answers the speed pipeline didn't start: the turn they follow, from the latency marks
    // (the pipeline sets its own answers' turn timings, replacing these).
    const t = answerTimings(entry.id)
    if (
      t?.speech_end !== undefined &&
      t.answer_started !== undefined &&
      t.answer_started - t.speech_end < TURN_LINK_MS
    ) {
      timeline.patch(entry.id, {
        speech_end: markToEpoch(t.speech_end),
        ...(t.eot_received !== undefined ? { eot: markToEpoch(t.eot_received) } : {})
      })
    }
    // A bank answer arrives finished.
    if (entry.state === 'done') answerDone(entry.id)
    if (isMockAnswers()) mockKind(entry.id)
  } else if (event.type === 'delta' && awaitingFirstToken.delete(event.id)) {
    mark('first_token', session, event.id)
  } else if (event.type === 'removed') {
    awaitingFirstToken.delete(event.id)
    timeline.delete(event.id)
  } else if (event.type === 'delta' && mockDrafts.has(event.id)) {
    // Mock: the draft becomes the full answer partway through.
    const count = (mockDrafts.get(event.id) ?? 0) + 1
    mockDrafts.set(event.id, count)
    if (count === 40) {
      mockDrafts.delete(event.id)
      controller.setMeta(event.id, { kind: 'answer' })
    }
  } else if (event.type === 'state' && ['done', 'cancelled', 'error'].includes(event.state)) {
    awaitingFirstToken.delete(event.id)
    mark('answer_done', session, event.id)
    timeline.patch(event.id, { done: Date.now() })
  }
}

/** A bank answer is finished as soon as it shows. */
function answerDone(id: string): void {
  timeline.patch(id, { done: Date.now() })
  saveAnswer(id)
}

/**
 * The ⚡ badge: first line on screen − speech end (or − the request, for answers without a
 * turn). Updated whenever either end changes (a draft's speech end is corrected at the end
 * of the turn).
 */
function refreshBadge(id: string): void {
  const row = timeline.get(id)
  if (!row) return
  const ms = badgeMs(row)
  const entry = controller.history().find((e) => e.id === id)
  if (ms === null || !entry || entry.latencyMs === ms) return
  controller.setMeta(id, { latencyMs: ms })
}

/** The overlay painted the answer's first line. */
export function answerRendered(id: string, at: number): void {
  if (!timeline.patch(id, { first_line_rendered: Math.min(at, Date.now()) })) return
  refreshBadge(id)
  const row = timeline.get(id)
  // Finished already (a fast answer, a bank answer): its saved timeline gets the render time.
  if (row?.latency.done !== null && row) void updateAnswerLatency(id, row.latency)
  maybeSuggestFastLane()
}

/**
 * Once: if the median ⚡ of the last 5 answers is above 1.5 s, suggest a faster fast lane,
 * naming the fastest provider measured (the configured ones are measured first).
 */
function maybeSuggestFastLane(): void {
  const badges = timeline
    .recent(50)
    .map(badgeMs)
    .filter((v): v is number => v !== null)
  if (!shouldSuggestFastLane(badges, getSettings().fastLaneSuggestionShown)) return
  updateSettings({ fastLaneSuggestionShown: true })
  const p50 = quantile(badges.slice(-SLOW_WINDOW), 0.5)
  log.info(`Answers are slow (p50 ${p50} ms over ${SLOW_WINDOW}): suggesting a faster fast lane`)
  void measureProviderTtft()
    .catch(() => {})
    .then(() =>
      sendToOverlay(IpcChannels.events.OverlayToast, {
        text: fastLaneSuggestion(p50, getWarmTtft()),
        tone: 'warning'
      })
    )
}

/** Dev mock: shows every source tag (Bank, Draft → Answer, Answer). */
let mockCount = 0
const mockDrafts = new Map<string, number>()
function mockKind(id: string): void {
  const entry = controller.history().find((e) => e.id === id)
  // Only plain answers: the speed pipeline's drafts, bank answers and fast-lane answers carry
  // their real kind.
  if (!entry || entry.kind !== 'answer' || entry.lane === 'fast') return
  const n = mockCount++ % 3
  if (n === 0) controller.setMeta(id, { kind: 'bank' })
  else if (n === 1) {
    controller.setMeta(id, { kind: 'draft' })
    mockDrafts.set(id, 0)
  }
}

/**
 * Voice profile learning: every 10 feedback signals the fast lane summarises them into
 * preferences. A session reads them when it starts (the prompt prefix stays the same within it).
 */
const voiceLearner = new VoiceLearner({
  read: () => readVoiceProfile(),
  save: (preferences, summarizedAt) => void savePreferences(preferences, summarizedAt),
  complete: (request) =>
    completeLlm({
      ...request,
      json: { name: 'voice_profile', schema: SUMMARY_SCHEMA },
      timeoutMs: 20_000
    }),
  log
})
let sessionVoice: VoicePreferences | null = readVoiceProfile().preferences

/** 👍 / 👎 an answer: saved for the voice profile and shown on the answer. */
export function rateAnswer(id: string, rating: 1 | -1 | null): void {
  const entry = controller.history().find((e) => e.id === id)
  if (!entry) throw new Error('That answer is no longer in the history')
  saveRating({ id, question: entry.question ?? entry.action ?? '', answer: entry.text }, rating)
  controller.setMeta(id, { rating: rating ?? undefined })
  if (rating !== null) void voiceLearner.maybeSummarize()
}

/** An answer rewritten in the Report: what the user would rather say (voice profile). */
export function noteAnswerEdit(entry: {
  id: string
  question: string
  before: string
  after: string
}): void {
  if (entry.before.trim() === entry.after.trim()) return
  saveEdit(entry)
  void voiceLearner.maybeSummarize()
}

// The cost guard's warning (src/main/llm/costGuard.ts) shows on the overlay.
setCostWarningListener((text) =>
  sendToOverlay(IpcChannels.events.OverlayToast, { text, tone: 'warning' })
)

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
    createdAt: entry.createdAt,
    latency: timeline.get(id)?.latency
  })
}

/** The latest detected question, if it was asked within the Assist window. */
export function recentDetectedQuestion(): { question: string; detectedAt: number } | null {
  if (!lastDetected) return null
  return Date.now() - lastDetected.detectedAt <= ASSIST_WINDOW_SECONDS * 1000
    ? { question: lastDetected.question, detectedAt: lastDetected.detectedAt }
    : null
}

let busyListener: (busy: boolean) => void = () => {}

/** Called when an answer starts or the last running one ends (for the status dot). */
export function setAssistBusyListener(listener: (busy: boolean) => void): void {
  busyListener = listener
}

const controller = new AssistController({
  // Max length (Settings > AI & Answers): caps the output budget.
  stream: (req) => {
    const cap = getSettings().maxAnswerTokens
    return assist(cap > 0 ? { ...req, maxTokens: Math.min(req.maxTokens, cap) } : req)
  },
  cancel: (lane) => cancelAssist(lane),
  transcript: () => getTranscriptSnapshot().segments,
  settings: () => {
    const s = getSettings()
    const session = currentSession()
    return {
      mode: s.sessionMode,
      answer: { format: s.answerFormat, length: s.answerLength, tone: s.answerTone },
      language: s.transcriptionLanguage,
      codingMode: { enabled: s.codingMode, language: s.codingLanguage },
      session: {
        company: session.company,
        role: session.role,
        round: session.plan?.round,
        interviewers: session.plan?.interviewers,
        jd: session.plan?.jd,
        deal: session.plan?.deal,
        details: session.context
      },
      // The session's resume (wizard) wins over the general profile.
      profile: session.resumeText || profileText(),
      // The session's own instructions, then the playbook's in use.
      instructions: [session.instructions, activePlaybookInstructions()]
        .map((i) => i?.trim() ?? '')
        .filter(Boolean)
        .join('\n\n'),
      voice: { preferred: s.preferredPhrases, banned: s.bannedPhrases, learned: sessionVoice },
      // The Context tab's story bank (titles) once it's made.
      stories: contextStoryTitles(),
      // Used when document search can't run (no embedding key): documents whole, capped.
      docs: wholeDocuments()
    }
  },
  emit: (event) => {
    if (event.type === 'state' && event.state === 'error') log.warn(`Answer failed: ${event.error}`)
    // The overlay gets the event first, then any details it triggers (latency, kind).
    broadcast('assist', event)
    markAnswer(event)
    // Saved after the timeline has its "done" time.
    if (event.type === 'state' && event.state === 'done') saveAnswer(event.id)
    notifyActivity()
  },
  detectedQuestion: recentDetectedQuestion,
  retrieve: (query) => retrieve(query),
  onBusyChange: (busy) => busyListener(busy),
  pinnedStory: () => pinnedStory(),
  onPinnedStoryUsed: (id) => pinnedStoryUsed(id)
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
 * Chat: a message typed to the assistant, with the attached files (pasted or dropped) and the
 * answer on screen (what "that answer" means).
 */
export function runChat(message: string, onScreenId?: string): string {
  if (!getOverlayWindow()?.isVisible()) showOverlay()
  const id = controller.chat({ message, onScreenId, attachments: takePendingAttachments() })
  log.info('Chat message')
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

/**
 * Multi-screenshot: captures a screenshot and adds it to the pending attachments without
 * answering. The next request (e.g. Screenshot + answer) sends them all. Returns how many are
 * queued, or null if the capture was cancelled.
 */
export async function queueScreenshot(): Promise<number | null> {
  const screenshot = await captureScreenshot()
  if (!screenshot) return null
  if (!getOverlayWindow()?.isVisible()) showOverlay()
  return queueAttachment(screenshot)
}

export function regenerateAnswer(
  id: string,
  adjust?: 'shorter' | 'longer' | 'deeper' | 'expand'
): string | null {
  // Shorter / Expand say the answer was too long or too short (voice profile).
  if (adjust === 'shorter' || adjust === 'expand') {
    const entry = controller.history().find((e) => e.id === id)
    if (entry) {
      saveAdjustment({ id, question: entry.question ?? entry.action ?? '' }, adjust)
      void voiceLearner.maybeSummarize()
    }
  }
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
  // A new session: the latest learned preferences go in its prompt prefix.
  sessionVoice = readVoiceProfile().preferences
  clearPendingAttachments()
  autoLimiter.reset()
  pipeline.reset()
  controller.reset()
  resetTerms()
}

/**
 * The speed pipeline (src/main/speed/answerPipeline.ts): Them's questions answered from the turn
 * events, drafts on the fast lane, Deeper on the quality lane. The answer bank holds answers
 * saved from the Session Report (src/main/report/answerBank.ts).
 */
const pipeline = new AnswerPipeline({
  sink: {
    showBank: (question, hit) => controller.showBank(question, hit.answer),
    startAnswer: (options) => controller.answerQuestion(options),
    promote: (id, question) => controller.promote(id, question),
    discard: (id) => controller.discard(id),
    abort: (id) => controller.abort(id),
    isLive: (id) => controller.isLive(id),
    offerQuestion: (question) => {
      const detected: DetectedQuestion = { question, source: 'heuristic', detectedAt: Date.now() }
      lastDetected = detected
      notifyActivity()
      sendToOverlay(IpcChannels.events.AssistQuestionDetected, detected)
    }
  },
  bank: answerBank,
  // Auto Answer's rate limit (one per 3 s), shared by turns and detected questions.
  allowAuto: () => autoLimiter.tryAcquire(),
  classify: instantClassifier(() => {
    const s = getSettings()
    return { language: s.transcriptionLanguage, ignoreSmallTalk: s.ignoreSmallTalk }
  }),
  // The classifier's type, else keywords: coding questions start both lanes (approach + code).
  isCoding: (question, type) =>
    type ? type === 'coding' || type === 'system_design' : detectCodingKind(question) !== null,
  // The turn's timings (the final end of turn corrects the eager ones), then the ⚡ badge.
  timing: (id, values) => {
    timeline.patch(id, values, { correct: true })
    refreshBadge(id)
  },
  settings: () => {
    const s = getSettings()
    return {
      autoAnswer: s.autoAnswer,
      bankThreshold: s.answerBankThreshold,
      // Depth Expert (wizard) is the long answer length.
      expert: s.answerLength === 'long'
    }
  },
  log
})
