import { z } from 'zod'
import type { IpcInvokeChannel, IpcRequest } from '@shared/ipc'
import { AUDIO_CHUNK_SAMPLES, AUDIO_SAMPLE_RATE, AUDIO_SOURCES } from '@shared/audio'
import { KEY_PROVIDERS, MAX_KEY_LENGTH } from '@shared/keys'
import { STT_PROVIDERS } from '@shared/stt'
import { LLM_PROVIDERS } from '@shared/llmModels'
import { ANSWER_FORMATS, ANSWER_LENGTHS, ANSWER_TONES, SESSION_MODES } from '@shared/answers'
import { SHORTCUT_ACTIONS, type ShortcutBindingsPatch } from '@shared/shortcuts'

/**
 * Runtime validation for every request payload coming from a renderer.
 *
 * The type annotation ties each schema to its request type in src/shared/ipc.ts,
 * so a missing channel or a schema that doesn't match its type fails to compile.
 * Use `z.strictObject` for object payloads so unknown keys are rejected.
 */

const level = z.number().min(0).max(1)

const captureErrorCode = z.enum([
  'no-audio',
  'denied',
  'device-busy',
  'device-changed',
  'ended',
  'worklet-failed',
  'worker-crashed',
  'unknown'
])

const provider = z.strictObject({ provider: z.enum(KEY_PROVIDERS) })

const accelerator = z.string().trim().min(1).max(64)

const shortcutBindingsPatch = z.strictObject(
  Object.fromEntries(
    SHORTCUT_ACTIONS.map((action) => [action, accelerator.nullable().optional()])
  ) as Record<(typeof SHORTCUT_ACTIONS)[number], z.ZodOptional<z.ZodNullable<typeof accelerator>>>
) satisfies z.ZodType<ShortcutBindingsPatch>

export const requestSchemas: { [C in IpcInvokeChannel]: z.ZodType<IpcRequest<C>> } = {
  'audio:chunk': z.strictObject({
    source: z.enum(AUDIO_SOURCES),
    seq: z.number().int().nonnegative(),
    sampleRate: z.literal(AUDIO_SAMPLE_RATE),
    pcm: z.instanceof(Int16Array).refine((a) => a.length === AUDIO_CHUNK_SAMPLES, {
      message: `Expected ${AUDIO_CHUNK_SAMPLES} samples`
    }),
    rms: level,
    peak: level,
    timestamp: z.number()
  }),
  'audio:status': z.discriminatedUnion('state', [
    z.strictObject({ source: z.enum(AUDIO_SOURCES), state: z.literal('capturing') }),
    z.strictObject({ source: z.enum(AUDIO_SOURCES), state: z.literal('stopped') }),
    z.strictObject({
      source: z.enum(AUDIO_SOURCES),
      state: z.literal('failed'),
      code: captureErrorCode,
      detail: z.string().max(500).optional()
    })
  ]),
  'audio:getMicState': z.undefined(),
  'audio:setMicMuted': z.strictObject({ muted: z.boolean() }),
  'audio:saveDebugRecording': z.undefined(),
  'app:getVersion': z.undefined(),
  'app:getInfo': z.undefined(),
  'app:quit': z.undefined(),
  // Content checks (format, encryption) happen in the keystore, which returns clear messages.
  'keys:set': z.strictObject({
    provider: z.enum(KEY_PROVIDERS),
    key: z
      .string()
      .min(1)
      .max(MAX_KEY_LENGTH * 2)
  }),
  'keys:has': provider,
  'keys:delete': provider,
  'keys:test': provider,
  'overlay:hide': z.undefined(),
  'overlay:requestFocus': z.undefined(),
  'overlay:releaseFocus': z.strictObject({ restore: z.boolean() }),
  'settings:get': z.undefined(),
  'settings:update': z.strictObject({
    stealthMode: z.boolean().optional(),
    launchAtStartup: z.boolean().optional(),
    captureMic: z.boolean().optional(),
    micDeviceId: z.string().max(512).nullable().optional(),
    audioDebugBuffer: z.boolean().optional(),
    sttProvider: z.enum(STT_PROVIDERS).optional(),
    transcriptionLanguage: z
      .string()
      .regex(/^(multi|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/)
      .optional(),
    vocabulary: z.array(z.string().trim().min(1).max(100)).max(200).optional(),
    llmProvider: z.enum(LLM_PROVIDERS).optional(),
    // '' = provider default; otherwise a model id as the provider's API lists it
    llmModel: z
      .string()
      .max(100)
      .regex(/^$|^[\w.:/-]+$/)
      .optional(),
    sessionMode: z.enum(SESSION_MODES).optional(),
    answerFormat: z.enum(ANSWER_FORMATS).optional(),
    answerLength: z.enum(ANSWER_LENGTHS).optional(),
    answerTone: z.enum(ANSWER_TONES).optional(),
    ignoreSmallTalk: z.boolean().optional(),
    autoAnswer: z.boolean().optional()
  }),
  'shortcuts:get': z.undefined(),
  'shortcuts:update': shortcutBindingsPatch,
  'shortcuts:reset': z.undefined(),
  'shortcuts:setRecording': z.strictObject({ recording: z.boolean() }),
  'stealth:getInfo': z.undefined(),
  'transcript:get': z.undefined(),
  'stt:runTest': z.undefined(),
  'llm:listModels': z.strictObject({ provider: z.enum(LLM_PROVIDERS) }),
  'llm:getUsage': z.undefined(),
  'assist:run': z.strictObject({
    question: z.string().max(2000).optional(),
    source: z.enum(['ask', 'detected']).optional()
  }),
  'assist:stop': z.undefined(),
  'assist:regenerate': z.strictObject({
    id: z.uuid(),
    adjust: z.enum(['shorter', 'longer']).optional()
  }),
  'assist:getHistory': z.undefined(),
  'clipboard:writeText': z.strictObject({ text: z.string().max(200_000) }),
  'stealth:runCaptureTest': z.undefined(),
  'window:openSettings': z.undefined(),
  'window:closeSelf': z.undefined()
}
