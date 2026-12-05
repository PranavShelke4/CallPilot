import { useEffect, useRef, useState } from 'react'
import { IDLE_PRACTICE, type PracticeState } from '@shared/practice'
import { bridge } from '../lib/bridge'
import { speak } from './speech'

export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

/** The practice interview's state (main is the source of truth). */
export function usePracticeState(): PracticeState {
  const [state, setState] = useState<PracticeState>(IDLE_PRACTICE)
  useEffect(() => {
    const off = bridge().on('practice:changed', setState)
    void bridge()
      .invoke('practice:get')
      .then(setState)
      .catch(() => {})
    return off
  }, [])
  return state
}

/**
 * Says the interviewer's current line when main asks for it (status "speaking"), then tells main
 * it was spoken. Returns a note when the chosen voice couldn't be used.
 */
export function useInterviewerVoice(
  state: PracticeState,
  voice: string,
  hasOpenAi: boolean
): string | null {
  const [note, setNote] = useState<string | null>(null)
  const settings = useRef({ voice, hasOpenAi })
  useEffect(() => {
    settings.current = { voice, hasOpenAi }
  }, [voice, hasOpenAi])

  const speaking = state.status === 'speaking'
  const id = state.current?.id
  const text = state.current?.text
  useEffect(() => {
    if (!speaking || !id || !text) return
    const controller = new AbortController()
    const startedAt = Date.now()
    const { voice: v, hasOpenAi: openai } = settings.current
    speak(text, v, openai, controller.signal, (reason) =>
      setNote(`Used the system voice: ${reason}`)
    )
      .catch((error: unknown) => {
        if (controller.signal.aborted) throw error
        // No voice at all: the line is on screen; carry on.
        setNote(errorText(error))
      })
      .then(() => bridge().invoke('practice:step', { step: 'spoken', id, startedAt }))
      .catch(() => {})
    return () => controller.abort()
  }, [speaking, id, text])

  return note
}
