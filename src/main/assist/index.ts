/**
 * Assist (Ctrl+Enter / Ask box): answers from the last ~60 s of transcript with the
 * provider, model and answer settings chosen in Settings, streamed to the overlay.
 */
import { IpcChannels } from '@shared/ipc'
import { assist, cancelAssist } from '../llm'
import { createLogger } from '../logger'
import { getSettings } from '../settings'
import { getTranscriptSnapshot } from '../stt'
import { getOverlayWindow, sendToOverlay, showOverlay } from '../windows'
import { AssistController } from './controller'

const log = createLogger('assist')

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
  onBusyChange: (busy) => busyListener(busy)
})

/** Starts an answer and makes sure the overlay is visible to show it. */
export function runAssist(question?: string): string {
  if (!getOverlayWindow()?.isVisible()) showOverlay()
  const id = controller.run({ question })
  log.info(question ? 'Answering a typed question' : 'Assist')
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
  controller.reset()
}
