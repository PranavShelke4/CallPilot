import { MAX_EXPLAIN_TEXT } from '@shared/terms'
import { OPENAI_VOICES, PRACTICE_MODES } from '@shared/practice'
import { MAX_PLAYBOOKS, playbookSchema } from '@shared/playbooks'
import { z } from 'zod'
import type { IpcInvokeChannel, IpcRequest } from '@shared/ipc'
import { AUDIO_CHUNK_SAMPLES, AUDIO_SAMPLE_RATE, AUDIO_SOURCES } from '@shared/audio'
import { KEY_PROVIDERS, MAX_KEY_LENGTH } from '@shared/keys'
import { STT_PROVIDERS } from '@shared/stt'
import { MAX_PDF_BYTES } from '@shared/attachments'
import { CODING_LANGUAGES } from '@shared/coding'
import { MAX_SESSION_FILE_BYTES, MAX_SESSION_FILES } from '@shared/sessions'
import { EMBEDDING_PROVIDERS, LLM_PROVIDERS } from '@shared/llmModels'
import {
  BUILTIN_ACTIONS,
  CUSTOM_ACTION_ID,
  MAX_ACTION_NAME,
  MAX_ACTION_PROMPT,
  MAX_CUSTOM_ACTIONS
} from '@shared/actions'
import { ANSWER_FORMATS, ANSWER_LENGTHS, ANSWER_TONES, SESSION_MODES } from '@shared/answers'
import { SHORTCUT_ACTIONS, type ShortcutBindingsPatch } from '@shared/shortcuts'
import { STREAM_NAMES, type StreamName } from '@shared/streams'
import { SESSION_TYPES } from '@shared/home'
import { MAX_RESUME_BYTES } from '@shared/resumes'
import { DEPTHS, LANES, MAX_SESSION_INSTRUCTIONS } from '@shared/wizard'
import { OVERLAY_FONT_SIZE, OVERLAY_OPACITY, TELEPROMPTER_WPM } from '@shared/tokens'

/** A document as a file (bytes) or pasted text. */
const documentInput = z
  .strictObject({
    name: z.string().min(1).max(260),
    data: z
      .instanceof(Uint8Array)
      .refine((d) => d.length > 0 && d.length <= MAX_SESSION_FILE_BYTES)
      .optional(),
    text: z.string().min(1).max(500_000).optional()
  })
  .refine((d) => !!d.data !== !!d.text, { message: 'Send a file or pasted text' })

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

/** One 40 ms audio frame from the audio worker (checked on every "audio:them"/"audio:me" message). */
export const audioChunkSchema = z.strictObject({
  source: z.enum(AUDIO_SOURCES),
  seq: z.number().int().nonnegative(),
  sampleRate: z.literal(AUDIO_SAMPLE_RATE),
  pcm: z.instanceof(Int16Array).refine((a) => a.length === AUDIO_CHUNK_SAMPLES, {
    message: `Expected ${AUDIO_CHUNK_SAMPLES} samples`
  }),
  rms: level,
  peak: level,
  timestamp: z.number()
})

/** A level reading from the audio worker (every 50 ms per source, "audio:level"). */
export const audioLevelSchema = z.strictObject({
  source: z.enum(AUDIO_SOURCES),
  rms: level,
  peak: level
})

const shortList = z.array(z.string().max(300)).max(40)
const jdAnalysis = z.strictObject({
  mustHave: shortList,
  niceToHave: shortList,
  responsibilities: shortList,
  seniority: z.string().max(100),
  keywords: shortList
})

const plannedSession = z.strictObject({
  type: z.enum(SESSION_TYPES),
  company: z.string().max(200),
  role: z.string().max(200),
  round: z.string().max(100).optional(),
  companyDomain: z.string().max(200).optional(),
  language: z.string().max(20).optional(),
  scheduledAt: z.iso.datetime().nullable().optional(),
  jdText: z.string().max(50_000).optional(),
  instructions: z.string().max(5_000).optional(),
  resumeId: z.string().max(100).nullable().optional(),
  interviewers: z
    .array(z.strictObject({ name: z.string().max(200), linkedin: z.string().max(500) }))
    .max(10)
    .optional(),
  jd: jdAnalysis.nullable().optional(),
  deal: z
    .strictObject({
      prospectCompany: z.string().max(200),
      contact: z.string().max(300),
      painPoints: shortList,
      offer: z.string().max(5_000),
      pricingNotes: z.string().max(5_000),
      objections: shortList
    })
    .nullable()
    .optional(),
  style: z
    .strictObject({
      format: z.enum(ANSWER_FORMATS),
      depth: z.enum(DEPTHS),
      tone: z.enum(ANSWER_TONES),
      codingLanguage: z.enum(CODING_LANGUAGES),
      autoAnswer: z.boolean(),
      lane: z.enum(LANES),
      instructions: z.string().max(MAX_SESSION_INSTRUCTIONS)
    })
    .optional()
})

export const requestSchemas: { [C in IpcInvokeChannel]: z.ZodType<IpcRequest<C>> } = {
  'stream:open': z.strictObject({ name: z.enum(STREAM_NAMES as [StreamName, ...StreamName[]]) }),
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
  'audio:getSources': z.undefined(),
  'audio:getEcho': z.undefined(),
  'audio:setMuted': z.strictObject({ source: z.enum(AUDIO_SOURCES), muted: z.boolean() }),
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
    stealthUnlocked: z.boolean().optional(),
    launchAtStartup: z.boolean().optional(),
    captureMic: z.boolean().optional(),
    micDeviceId: z.string().max(512).nullable().optional(),
    audioDebugBuffer: z.boolean().optional(),
    sttProvider: z.enum(STT_PROVIDERS).optional(),
    transcriptionLanguage: z
      .string()
      .regex(/^(multi|hinglish|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/)
      .optional(),
    hinglishProvider: z.enum(STT_PROVIDERS).optional(),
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
    autoAnswer: z.boolean().optional(),
    screenshotSelectRegion: z.boolean().optional(),
    saveScreenshots: z.boolean().optional(),
    codingMode: z.boolean().optional(),
    codingLanguage: z.enum(CODING_LANGUAGES).optional(),
    embeddingProvider: z.enum(EMBEDDING_PROVIDERS).optional(),
    saveTranscripts: z.boolean().optional(),
    cloudMode: z.enum(['own-keys', 'cloud']).optional(),
    cloudUrl: z
      .string()
      .trim()
      .max(200)
      .regex(
        /^$|^https?:\/\/[^\s/]+(:\d+)?\/?$/,
        'Use the server address, e.g. https://api.example.com'
      )
      .optional(),
    autoDeleteDays: z.number().int().min(0).max(3650).optional(),
    theme: z.enum(['system', 'dark', 'light']).optional(),
    overlayOpacity: z.number().min(OVERLAY_OPACITY.min).max(OVERLAY_OPACITY.max).optional(),
    turnSensitivity: z.number().min(0).max(1).optional(),
    fastLlmProvider: z.union([z.enum(LLM_PROVIDERS), z.literal('')]).optional(),
    fastLlmModel: z.string().max(100).optional(),
    maxAnswerTokens: z.number().int().min(0).max(8000).optional(),
    speculativeDrafts: z.boolean().optional(),
    answerBankThreshold: z.number().min(0.5).max(1).optional(),
    warmUpOnStart: z.boolean().optional(),
    preferredPhrases: z.array(z.string().max(200)).max(50).optional(),
    bannedPhrases: z.array(z.string().max(200)).max(50).optional(),
    costWarnUsd: z.number().min(0).max(1000).optional(),
    // The user's own playbooks (presets live in code and can't be saved here).
    playbooks: z
      .array(playbookSchema.refine((p) => !p.id.startsWith('preset-'), 'Presets can’t be edited'))
      .max(MAX_PLAYBOOKS)
      .optional(),
    activePlaybookId: z.string().max(80).nullable().optional(),
    clipboardHelper: z.boolean().optional(),
    speakingCoach: z.boolean().optional(),
    contextTab: z.boolean().optional(),
    practiceVoice: z.string().max(200).optional(),
    meetingDetection: z.boolean().optional(),
    teleprompterWpm: z
      .number()
      .int()
      .min(TELEPROMPTER_WPM.min)
      .max(TELEPROMPTER_WPM.max)
      .optional(),
    overlayFontSize: z
      .number()
      .int()
      .min(OVERLAY_FONT_SIZE.min)
      .max(OVERLAY_FONT_SIZE.max)
      .optional(),
    embeddingModel: z
      .string()
      .max(100)
      .regex(/^$|^[\w.:/-]+$/)
      .optional(),
    quickActions: z
      .array(
        z.strictObject({
          id: z
            .string()
            .refine(
              (id) =>
                (BUILTIN_ACTIONS as readonly string[]).includes(id) || CUSTOM_ACTION_ID.test(id),
              'Unknown action id'
            ),
          builtin: z.enum(BUILTIN_ACTIONS).nullable(),
          name: z.string().trim().max(MAX_ACTION_NAME),
          prompt: z.string().max(MAX_ACTION_PROMPT),
          style: z.enum(['speak', 'notes']),
          shortcut: z.string().max(60).nullable(),
          enabled: z.boolean()
        })
      )
      .max(BUILTIN_ACTIONS.length + MAX_CUSTOM_ACTIONS)
      .optional()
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
  'assist:chat': z.strictObject({
    message: z.string().trim().min(1).max(4000),
    onScreenId: z.uuid().optional()
  }),
  'assist:stop': z.undefined(),
  'assist:regenerate': z.strictObject({
    id: z.uuid(),
    adjust: z.enum(['shorter', 'longer', 'deeper', 'expand']).optional()
  }),
  'assist:getHistory': z.undefined(),
  'assist:rendered': z.strictObject({ id: z.uuid(), at: z.number().int().positive() }),
  'assist:runAction': z.strictObject({ id: z.string().max(60) }),
  'attachments:add': z.strictObject({
    name: z.string().min(1).max(260),
    data: z.instanceof(Uint8Array).refine((d) => d.length > 0 && d.length <= MAX_PDF_BYTES, {
      message: 'File is empty or over 20 MB'
    })
  }),
  'attachments:remove': z.strictObject({ id: z.uuid() }),
  'attachments:list': z.undefined(),
  'screenshot:selection': z.strictObject({
    rect: z
      .strictObject({
        x: z.number().finite(),
        y: z.number().finite(),
        width: z.number().finite().nonnegative(),
        height: z.number().finite().nonnegative()
      })
      .nullable()
  }),
  'screenshot:openFolder': z.undefined(),
  'session:start': z.strictObject({
    setup: z.strictObject({
      title: z.string().max(120),
      mode: z.enum(SESSION_MODES),
      company: z.string().max(200),
      role: z.string().max(20_000),
      language: z.string().regex(/^(multi|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/),
      model: z
        .string()
        .max(100)
        .regex(/^$|^[\w.:/-]+$/)
    }),
    files: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(260),
          data: z
            .instanceof(Uint8Array)
            .refine((d) => d.length > 0 && d.length <= MAX_SESSION_FILE_BYTES)
        })
      )
      .max(MAX_SESSION_FILES)
  }),
  'session:get': z.undefined(),
  'session:end': z.undefined(),
  'cloud:getState': z.undefined(),
  'cloud:signIn': z.undefined(),
  'cloud:signOut': z.undefined(),
  'cloud:account': z.undefined(),
  'cloud:checkout': z.strictObject({
    product: z.enum(['monthly', 'yearly', 'credits']),
    quantity: z.number().int().min(1).max(100).optional(),
    gateway: z.enum(['stripe', 'razorpay'])
  }),
  'cloud:setAutoExtend': z.strictObject({ enabled: z.boolean() }),
  'cloud:extend': z.undefined(),
  'history:list': z.strictObject({ query: z.string().max(200) }),
  'history:detail': z.strictObject({ id: z.uuid() }),
  'history:editAnswer': z.strictObject({
    id: z.string().min(1).max(100),
    answer: z.string().trim().min(1).max(20_000)
  }),
  'history:delete': z.strictObject({ id: z.uuid() }),
  'history:markdown': z.strictObject({ id: z.uuid() }),
  'history:exportMarkdown': z.strictObject({ id: z.uuid() }),
  'history:exportPdf': z.strictObject({ id: z.uuid(), html: z.string().max(5_000_000) }),
  'playbooks:use': z.strictObject({ id: z.string().max(80).nullable() }),
  'playbooks:export': z.strictObject({ id: z.string().max(80) }),
  'playbooks:import': z.undefined(),
  'terms:get': z.undefined(),
  'phone:status': z.undefined(),
  'context:get': z.undefined(),
  'context:generate': z.strictObject({ force: z.boolean().optional() }),
  'context:pinStory': z.strictObject({ id: z.string().max(20).nullable() }),
  'report:get': z.strictObject({ id: z.uuid() }),
  'practice:get': z.undefined(),
  'practice:start': z.strictObject({
    sessionId: z.uuid(),
    mode: z.enum(PRACTICE_MODES),
    questions: z.number().int().min(1).max(20),
    liveSuggestions: z.boolean()
  }),
  'practice:step': z.strictObject({
    step: z.enum(['spoken', 'done', 'repeat', 'skip', 'retry']),
    id: z.string().max(100).optional(),
    startedAt: z.number().finite().optional()
  }),
  'practice:end': z.undefined(),
  'meeting:prompt': z.undefined(),
  'meeting:respond': z.strictObject({
    action: z.enum(['start', 'dismiss', 'end', 'keep']),
    sessionId: z.uuid().optional()
  }),
  'practice:speak': z.strictObject({
    text: z.string().trim().min(1).max(1000),
    voice: z.enum(OPENAI_VOICES)
  }),
  'report:generate': z.strictObject({ id: z.uuid() }),
  'report:saveToBank': z.strictObject({ answerId: z.string().min(1).max(100) }),
  'report:removeFromBank': z.strictObject({ answerId: z.string().min(1).max(100) }),
  'report:hubspotSync': z.strictObject({
    id: z.uuid(),
    email: z.string().trim().max(254),
    dealId: z.string().trim().max(20),
    force: z.boolean().optional()
  }),
  'phone:pair': z.undefined(),
  'phone:cancelPairing': z.undefined(),
  'phone:disconnect': z.undefined(),
  'terms:explain': z.strictObject({
    term: z.string().trim().min(1).max(MAX_EXPLAIN_TEXT),
    context: z.string().max(2000).optional()
  }),
  'docs:list': z.undefined(),
  'docs:setProfile': documentInput,
  'docs:clearProfile': z.undefined(),
  'docs:add': documentInput,
  'docs:delete': z.strictObject({ id: z.uuid() }),
  'db:status': z.undefined(),
  'clipboard:writeText': z.strictObject({ text: z.string().max(200_000) }),
  'stealth:runCaptureTest': z.undefined(),
  'window:openSettings': z.undefined(),
  'window:openGallery': z.undefined(),
  'overlay:setCollapsed': z.strictObject({ collapsed: z.boolean() }),
  'overlay:getOpacity': z.undefined(),
  'overlay:setOpacity': z.strictObject({ opacity: z.number().min(0).max(1) }),
  'screenshot:capture': z.undefined(),
  'listening:get': z.undefined(),
  'resumes:list': z.undefined(),
  'resumes:parse': z.strictObject({
    name: z.string().min(1).max(260),
    data: z.instanceof(Uint8Array).refine((d) => d.length > 0 && d.length <= MAX_RESUME_BYTES, {
      message: 'File is empty or over 10 MB'
    })
  }),
  'resumes:create': z.strictObject({
    fileName: z.string().min(1).max(260),
    fileType: z.enum(['pdf', 'docx', 'text']),
    text: z.string().min(1).max(200_000)
  }),
  'resumes:reanalyse': z.strictObject({ id: z.string().min(1).max(100) }),
  'resumes:update': z.strictObject({
    id: z.string().min(1).max(100),
    patch: z.strictObject({
      label: z.string().max(200).optional(),
      headline: z.string().max(300).optional(),
      summary: z.string().max(10_000).optional(),
      skills: z.array(z.string().max(80)).max(60).optional()
    })
  }),
  'resumes:duplicate': z.strictObject({ id: z.string().min(1).max(100) }),
  'resumes:delete': z.strictObject({ id: z.string().min(1).max(100) }),
  'resumes:setDefault': z.strictObject({ id: z.string().min(1).max(100) }),
  'diagnostics:latency': z.undefined(),
  'diagnostics:measureProviders': z.undefined(),
  'voice:profile': z.undefined(),
  'audio:testRecord': z.strictObject({
    source: z.enum(AUDIO_SOURCES),
    seconds: z.number().int().min(1).max(30)
  }),
  'privacy:deleteAll': z.strictObject({ confirm: z.literal('DELETE') }),
  'settings:export': z.undefined(),
  'settings:reset': z.undefined(),
  'app:openLogs': z.undefined(),
  'providers:list': z.undefined(),
  'providers:check': z.undefined(),
  'home:companies': z.undefined(),
  'jd:import': z.strictObject({ url: z.string().min(4).max(2_000) }),
  'jd:analyze': z.strictObject({ text: z.string().min(1).max(200_000) }),
  'prep:start': z.strictObject({ sessionId: z.string().min(1).max(100) }),
  'prep:status': z.strictObject({ sessionId: z.string().min(1).max(100) }),
  'home:sessions': z.undefined(),
  'home:createSession': plannedSession,
  'home:updateSession': z.strictObject({ id: z.string().min(1).max(100), input: plannedSession }),
  'home:getSession': z.strictObject({ id: z.string().min(1).max(100) }),
  'home:startSession': z.strictObject({ id: z.string().min(1).max(100) }),
  'window:openHome': z.undefined(),
  'window:openWizard': z.strictObject({ sessionId: z.string().min(1).max(100).optional() }),
  'window:openReport': z.strictObject({ sessionId: z.string().min(1).max(100) }),
  'dev:mockAnswers': z.strictObject({ on: z.boolean() }),
  'dev:mockAnswersGet': z.undefined(),
  'assist:rate': z.strictObject({
    id: z.string().min(1).max(100),
    rating: z.union([z.literal(1), z.literal(-1), z.null()])
  }),
  'overlay:setTall': z.strictObject({ tall: z.boolean() }),
  'overlay:setWidth': z.strictObject({ width: z.number().int().min(400).max(2000) }),
  'overlay:getWidth': z.undefined(),
  'overlay:snapUnderWebcam': z.undefined(),
  'overlay:topBarHover': z.strictObject({ hover: z.boolean() }),
  'listening:set': z.strictObject({ listening: z.boolean() }),
  'window:closeSelf': z.undefined()
}
