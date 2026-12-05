/** Shared, serialisable types used across main, preload and renderer. */
import type { Playbook } from './playbooks'
import { DEFAULT_QUICK_ACTIONS, type QuickAction } from './actions'
import type { AnswerFormat, AnswerLength, AnswerTone, SessionMode } from './answers'
import type { CloudMode } from './cloud'
import { OVERLAY_FONT_SIZE, OVERLAY_OPACITY, TELEPROMPTER_WPM, type ThemeSetting } from './tokens'
import type { CodingLanguage } from './coding'
import type { EmbeddingProviderId, LlmProviderId } from './llmModels'
import type { SttProviderId } from './stt'

export type Platform = 'win32' | 'darwin' | 'linux' | 'other'

export interface AppInfo {
  name: string
  platform: Platform
  /** True in the installed app, false when running from source (npm run dev). */
  packaged: boolean
}

/** What the assistant is doing right now. Drives the overlay status dot and the tray icon. */
export type OverlayStatus = 'idle' | 'listening' | 'thinking' | 'error'

/** User settings persisted by the main process (electron-store). */
export interface AppSettings {
  /** Exclude the overlay from screen share, recordings and screenshots. */
  stealthMode: boolean
  /** Allow turning stealth mode off while a session is live (locked on by default). */
  stealthUnlocked: boolean
  /** Start CallPilot (in the tray, overlay hidden) when you sign in to Windows. */
  launchAtStartup: boolean
  /** Capture your microphone ("Me" in the transcript) while listening. */
  captureMic: boolean
  /** Microphone deviceId; null = the Windows default microphone. */
  micDeviceId: string | null
  /** Keep the last 30 s of each audio stream in memory so it can be saved for debugging. */
  audioDebugBuffer: boolean
  /** Which speech-to-text service transcribes (switchable while listening). */
  sttProvider: SttProviderId
  /** Speech-to-text language code, 'multi' for multilingual, or 'hinglish'. */
  transcriptionLanguage: string
  /** Which speech-to-text service handles Hinglish (Hindi-English code-switching). */
  hinglishProvider: SttProviderId
  /** Names and terms to boost in transcription (keyterms), one per entry. */
  vocabulary: string[]
  /** Which LLM answers (Assist). */
  llmProvider: LlmProviderId
  /** Model id for that provider; '' = the provider's default from llmModels.ts. */
  llmModel: string
  /** What kind of conversation answers are for (shapes the prompt). */
  sessionMode: SessionMode
  answerFormat: AnswerFormat
  answerLength: AnswerLength
  answerTone: AnswerTone
  /** Don't report greetings and call logistics ("How are you?") as questions. */
  ignoreSmallTalk: boolean
  /** Answer every detected question automatically (max one per 5 s). */
  autoAnswer: boolean
  /** Buttons under the answer panel: the built-ins, then the user's own actions. */
  quickActions: QuickAction[]
  /** Screenshot and ask: drag a region first (Esc = full screen). Off: the full display. */
  screenshotSelectRegion: boolean
  /** Also write screenshots to disk (userData/screenshots). Off: memory only. */
  saveScreenshots: boolean
  /** Coding questions and screenshots get the coding / system design answer structure. */
  codingMode: boolean
  /** Language for code in Coding mode. */
  codingLanguage: CodingLanguage
  /** Embeddings for document retrieval (Anthropic has none: OpenAI or Gemini). */
  embeddingProvider: EmbeddingProviderId
  /** '' = the provider's default embedding model. */
  embeddingModel: string
  /** Save transcripts to session history (answers and notes are saved either way). */
  saveTranscripts: boolean
  /** Delete sessions older than this many days; 0 = keep them. */
  autoDeleteDays: number
  /** "Use my own API keys" or "Use CallPilot cloud (account)". */
  cloudMode: CloudMode
  /** CallPilot cloud server URL ('' = not set). */
  cloudUrl: string
  /** Colour theme: follow the OS, or force dark / light. */
  theme: ThemeSetting
  /** Overlay text size in px (answers and transcript; other text scales with it). */
  overlayFontSize: number
  /** Teleprompter scroll speed, words per minute. */
  teleprompterWpm: number
  /** Overlay panels' opacity, 0.3 to 1 (1 = solid). */
  overlayOpacity: number
  /** 0 (waits longer before a turn counts as finished) to 1 (reacts quickly). */
  turnSensitivity: number
  /** Fast lane (question checks, drafts, quick calls): '' = the answer provider. */
  fastLlmProvider: LlmProviderId | ''
  /** Fast lane model; '' = that provider's fast model. */
  fastLlmModel: string
  /** Output cap for answers in tokens; 0 = automatic (by length). */
  maxAnswerTokens: number
  /** Speculative drafts (a fast first answer, replaced by the full one). */
  speculativeDrafts: boolean
  /** Answer bank: how close a prepared answer must match to be used (0.5 to 1). */
  answerBankThreshold: number
  /** The one-time "answers are slow: switch the fast lane" suggestion was shown. */
  fastLaneSuggestionShown: boolean
  /** Warm up the AI connection when a session starts (first answer comes faster). */
  warmUpOnStart: boolean
  /** Voice profile: phrases answers should use, and phrases they must avoid. */
  preferredPhrases: string[]
  bannedPhrases: string[]
  /** Cost guard: warn when a session's LLM cost passes this many USD; 0 = off. */
  costWarnUsd: number
  /** The user's playbooks (the presets are in code: src/shared/playbooks.ts). */
  playbooks: Playbook[]
  /** The playbook in use (a preset or one of `playbooks`), or null. */
  activePlaybookId: string | null
  /**
   * Clipboard helper: copying a word or short phrase shows an "Explain?" chip in the overlay
   * for 4 s. Off by default (the clipboard is only read while it's on).
   */
  clipboardHelper: boolean
  /**
   * Speaking coach: the strip at the bottom of the panel (talk share, pace, fillers, long
   * pauses) and its gentle nudges.
   */
  speakingCoach: boolean
  /** The Context tab in the answer panel (⋮ › Context tab). */
  contextTab: boolean
  /**
   * Practice interviewer's voice: '' (auto), "openai:<voice>" or "system:<voice name>"
   * (src/shared/practice.ts).
   */
  practiceVoice: string
  /**
   * Meeting detection: window titles are checked every 5 s for Zoom, Teams, Webex and Google
   * Meet, offering to start (and end) a session.
   */
  meetingDetection: boolean
}

/** Partial update to AppSettings. Keys left out (or undefined) are unchanged. */
export type AppSettingsPatch = { [K in keyof AppSettings]?: AppSettings[K] | undefined }

export const DEFAULT_SETTINGS: AppSettings = {
  stealthMode: true,
  stealthUnlocked: false,
  launchAtStartup: false,
  captureMic: true,
  micDeviceId: null,
  audioDebugBuffer: false,
  sttProvider: 'deepgram',
  transcriptionLanguage: 'en',
  hinglishProvider: 'deepgram',
  vocabulary: [],
  llmProvider: 'anthropic',
  llmModel: '',
  sessionMode: 'general',
  answerFormat: 'bullets',
  answerLength: 'medium',
  answerTone: 'professional',
  ignoreSmallTalk: true,
  autoAnswer: false,
  quickActions: DEFAULT_QUICK_ACTIONS,
  screenshotSelectRegion: true,
  saveScreenshots: false,
  codingMode: false,
  codingLanguage: 'python',
  embeddingProvider: 'openai',
  embeddingModel: '',
  saveTranscripts: true,
  autoDeleteDays: 0,
  cloudMode: 'own-keys',
  cloudUrl: '',
  theme: 'dark',
  overlayFontSize: OVERLAY_FONT_SIZE.default,
  teleprompterWpm: TELEPROMPTER_WPM.default,
  overlayOpacity: OVERLAY_OPACITY.default,
  turnSensitivity: 0.5,
  fastLlmProvider: '',
  fastLlmModel: '',
  maxAnswerTokens: 0,
  speculativeDrafts: false,
  answerBankThreshold: 0.85,
  fastLaneSuggestionShown: false,
  warmUpOnStart: true,
  preferredPhrases: [],
  bannedPhrases: [],
  costWarnUsd: 2,
  playbooks: [],
  activePlaybookId: null,
  clipboardHelper: false,
  speakingCoach: true,
  contextTab: false,
  practiceVoice: '',
  meetingDetection: false
}
