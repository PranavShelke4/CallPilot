/**
 * The Context tab's pack (src/shared/context.ts): made once per session on the quality model
 * when the tab is first opened (Refresh makes it again), kept in memory for the session. A
 * story can be pinned: the next answer gets it in its prompt, and the pin clears when an answer
 * that used it finishes (a draft thrown away doesn't use it up).
 */
import { BrowserWindow } from 'electron'
import type { ContextPack, ContextState, PinnedStory } from '@shared/context'
import { storyText } from '@shared/context'
import { IpcChannels } from '@shared/ipc'
import { effectiveModel } from '@shared/llmModels'
import { sendEvent } from '../ipc/events'
import { completeLlm } from '../llm'
import { createLogger } from '../logger'
import { profileText, wholeDocuments } from '../rag'
import { currentSession } from '../sessions'
import { getSettings } from '../settings'
import {
  buildPackMessages,
  hasPackInputs,
  PACK_MAX_TOKENS,
  PACK_SCHEMA,
  packSystem,
  parsePack,
  type PackInput
} from './pack'

const log = createLogger('context')

interface SessionPack {
  sessionId: string
  status: ContextState['status']
  pack: ContextPack | null
  error?: string | undefined
  generatedAt?: number | undefined
  pinnedStoryId: string | null
  /** Bumped by each generation, so an older one finishing late is ignored. */
  run: number
}

let state: SessionPack = { sessionId: '', status: 'empty', pack: null, pinnedStoryId: null, run: 0 }

/** The pack for the current session (a new session starts empty). */
function current(): SessionPack {
  const id = currentSession().id
  if (state.sessionId !== id) {
    state = { sessionId: id, status: 'empty', pack: null, pinnedStoryId: null, run: state.run + 1 }
  }
  return state
}

export function packInput(): PackInput {
  const session = currentSession()
  return {
    mode: session.mode,
    company: session.company,
    role: session.role,
    round: session.plan?.round ?? '',
    interviewers: session.plan?.interviewers ?? [],
    jd: session.plan?.jd ?? null,
    deal: session.plan?.deal ?? null,
    details: session.context,
    profile: session.resumeText || profileText() || '',
    docs: wholeDocuments().map((d) => ({ name: d.source, text: d.text }))
  }
}

export function getContextState(): ContextState {
  const s = current()
  return {
    status: s.status,
    pack: s.pack,
    error: s.error,
    generatedAt: s.generatedAt,
    pinnedStoryId: s.pinnedStoryId,
    hasInputs: hasPackInputs(packInput())
  }
}

function publish(): void {
  const next = getContextState()
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.ContextChanged, next)
  }
}

/**
 * Makes the pack (or returns the one made already). `force`: make it again. Resolves with the
 * state once it's ready or failed; the windows also get `context:changed` as it goes.
 */
export async function generateContext(force = false): Promise<ContextState> {
  const s = current()
  if (s.status === 'loading' || (s.status === 'ready' && !force)) return getContextState()
  const input = packInput()
  if (!hasPackInputs(input)) {
    s.status = 'error'
    s.error =
      'Nothing to build it from yet. Plan the session with a company, role, job description or resume, or add documents.'
    publish()
    return getContextState()
  }
  const run = ++s.run
  s.status = 'loading'
  s.error = undefined
  publish()
  try {
    const settings = getSettings()
    const reply = await completeLlm({
      system: packSystem(input.mode),
      messages: buildPackMessages(input),
      model: effectiveModel(settings.llmProvider, settings.llmModel),
      maxTokens: PACK_MAX_TOKENS,
      json: { name: 'context_pack', schema: PACK_SCHEMA },
      timeoutMs: 120_000
    })
    if (state !== s || s.run !== run) return getContextState()
    s.pack = parsePack(reply)
    s.status = 'ready'
    s.generatedAt = Date.now()
    // A refreshed pack has new stories: an old pin no longer points anywhere.
    if (s.pinnedStoryId && !s.pack.stories.some((st) => st.id === s.pinnedStoryId)) {
      s.pinnedStoryId = null
    }
    log.info(
      `Context pack ready (${s.pack.roleMap.length} requirements, ${s.pack.stories.length} stories)`
    )
  } catch (error) {
    if (state !== s || s.run !== run) return getContextState()
    s.status = s.pack ? 'ready' : 'error'
    s.error = error instanceof Error ? error.message : String(error)
    log.warn(`Context pack failed: ${s.error}`)
  }
  publish()
  return getContextState()
}

/** Pins a story to the next answer (null unpins). */
export function pinStory(id: string | null): ContextState {
  const s = current()
  if (id !== null && !s.pack?.stories.some((st) => st.id === id)) {
    throw new Error('That story is no longer in the pack.')
  }
  s.pinnedStoryId = id
  publish()
  return getContextState()
}

/** The pinned story, for the next answer's prompt. */
export function pinnedStory(): PinnedStory | null {
  const s = current()
  const story = s.pinnedStoryId ? s.pack?.stories.find((st) => st.id === s.pinnedStoryId) : null
  return story ? { id: story.id, title: story.title, text: storyText(story) } : null
}

/** An answer that used the pinned story finished: the pin clears. */
export function pinnedStoryUsed(id: string): void {
  const s = current()
  if (s.pinnedStoryId !== id) return
  s.pinnedStoryId = null
  publish()
}

/** Story titles for the answer prompt's story bank. */
export function contextStoryTitles(): string[] {
  return current().pack?.stories.map((s) => s.title) ?? []
}
