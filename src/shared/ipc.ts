/**
 * Typed IPC contract: the single source of truth for renderer <-> main messages.
 *
 * To add a channel:
 *   1. Add its name to `IpcChannels` (invoke = request/response, events = main -> renderer).
 *   2. Add its payload types to `IpcInvokeMap` or `IpcEventMap`.
 *   3. Invoke channels only: add a zod request schema in src/main/ipc/schemas.ts and
 *      register a handler with `registerHandler()`. The compiler fails until both exist.
 *
 * The renderer then gets autocomplete for `window.callpilot.invoke('...')`.
 *
 * Security: never add a channel whose response carries secrets (API keys, tokens).
 * Provider credentials stay in the main process.
 *
 * Keep this file free of runtime dependencies. It is bundled into the sandboxed preload.
 */
import type { Playbook } from './playbooks'
import type { TermChip, TermExplanation } from './terms'
import type { PhoneStatus } from './phone'
import type { ContextState } from './context'
import type { HubSpotSyncInfo, ReportBundle } from './report'
import type { OpenAiVoice, PracticeStartInput, PracticeState } from './practice'
import type { MeetingPrompt } from './meetings'
import type { VoicePreferences } from './voice'
import type {
  AudioControl,
  AudioSource,
  AudioSourceStates,
  CaptureStatus,
  DebugRecordingResult,
  EchoState,
  MicState
} from './audio'
import type { TranscriptSegment, TranscriptionStatus } from './transcript'
import type { SttTestProgress, SttTestResult } from './stt'
import type { LatencyDiagnostics } from './latency'
import type { ProvidersState } from './providers'
import type { AttachmentInfo, ScreenRect } from './attachments'
import type {
  DbStatus,
  SessionDetail,
  SessionEndResult,
  SessionFile,
  SessionInfo,
  SessionSetup,
  SessionSummary
} from './sessions'
import type { DocumentInput, KnowledgeInfo } from './knowledge'
import type { AccountResponse, CheckoutBody, CloudState, HeartbeatResponse } from './cloud'
import type { LlmModelList, LlmProviderId, LlmUsageEntry } from './llmModels'
import type { AnswerEntry, DetectedQuestion, RegenerateAdjust } from './assist'
import type { RendererStream, StreamName } from './streams'
import type { HomeSession, PlannedSessionInput } from './home'
import type { Resume, ResumePatch } from './resumes'
import type { JdAnalysis } from './wizard'
import type { PrepProgress } from './prep'
import type { KeyProvider, KeyStatus, KeyTestResult } from './keys'
import type { CaptureTestResult, StealthInfo } from './stealth'
import type { ShortcutActionEvent, ShortcutBindingsPatch, ShortcutsState } from './shortcuts'
import type { AppInfo, AppSettings, AppSettingsPatch, OverlayStatus } from './types'

/** Every channel name in the app. */

/** Settings > Profiles & Voice. */
export interface VoiceProfileView {
  liked: number
  disliked: number
  recent: { question: string; rating: 1 | -1; at: string }[]
  learned: VoicePreferences | null
  /** Feedback signals until the next summary. */
  untilNext: number
}
export const IpcChannels = {
  invoke: {
    StreamOpen: 'stream:open',
    AudioStatus: 'audio:status',
    AudioGetMicState: 'audio:getMicState',
    AudioSetMicMuted: 'audio:setMicMuted',
    AudioGetSources: 'audio:getSources',
    AudioGetEcho: 'audio:getEcho',
    AudioSetMuted: 'audio:setMuted',
    AudioSaveDebugRecording: 'audio:saveDebugRecording',
    AppGetVersion: 'app:getVersion',
    AppGetInfo: 'app:getInfo',
    AppQuit: 'app:quit',
    KeysSet: 'keys:set',
    KeysHas: 'keys:has',
    KeysDelete: 'keys:delete',
    KeysTest: 'keys:test',
    OverlayHide: 'overlay:hide',
    OverlayRequestFocus: 'overlay:requestFocus',
    OverlayReleaseFocus: 'overlay:releaseFocus',
    SettingsGet: 'settings:get',
    SettingsUpdate: 'settings:update',
    ShortcutsGet: 'shortcuts:get',
    ShortcutsUpdate: 'shortcuts:update',
    ShortcutsReset: 'shortcuts:reset',
    ShortcutsSetRecording: 'shortcuts:setRecording',
    StealthGetInfo: 'stealth:getInfo',
    TranscriptGet: 'transcript:get',
    SttRunTest: 'stt:runTest',
    LlmListModels: 'llm:listModels',
    LlmGetUsage: 'llm:getUsage',
    AssistRun: 'assist:run',
    AssistChat: 'assist:chat',
    AssistStop: 'assist:stop',
    AssistRegenerate: 'assist:regenerate',
    AssistRendered: 'assist:rendered',
    AssistGetHistory: 'assist:getHistory',
    AssistRunAction: 'assist:runAction',
    AttachmentsAdd: 'attachments:add',
    AttachmentsRemove: 'attachments:remove',
    AttachmentsList: 'attachments:list',
    ScreenshotSelection: 'screenshot:selection',
    ScreenshotOpenFolder: 'screenshot:openFolder',
    SessionStart: 'session:start',
    SessionGet: 'session:get',
    SessionEnd: 'session:end',
    CloudGetState: 'cloud:getState',
    CloudSignIn: 'cloud:signIn',
    CloudSignOut: 'cloud:signOut',
    CloudAccount: 'cloud:account',
    CloudCheckout: 'cloud:checkout',
    CloudSetAutoExtend: 'cloud:setAutoExtend',
    CloudExtend: 'cloud:extend',
    HistoryList: 'history:list',
    HistoryDetail: 'history:detail',
    HistoryEditAnswer: 'history:editAnswer',
    HistoryDelete: 'history:delete',
    HistoryMarkdown: 'history:markdown',
    HistoryExportMarkdown: 'history:exportMarkdown',
    HistoryExportPdf: 'history:exportPdf',
    PlaybooksUse: 'playbooks:use',
    PlaybooksExport: 'playbooks:export',
    PlaybooksImport: 'playbooks:import',
    TermsGet: 'terms:get',
    TermsExplain: 'terms:explain',
    PhoneStatus: 'phone:status',
    ContextGet: 'context:get',
    ContextGenerate: 'context:generate',
    ContextPinStory: 'context:pinStory',
    ReportGet: 'report:get',
    ReportGenerate: 'report:generate',
    ReportSaveToBank: 'report:saveToBank',
    ReportRemoveFromBank: 'report:removeFromBank',
    ReportHubSpotSync: 'report:hubspotSync',
    PracticeGet: 'practice:get',
    PracticeStart: 'practice:start',
    PracticeStep: 'practice:step',
    PracticeEnd: 'practice:end',
    PracticeSpeak: 'practice:speak',
    MeetingPrompt: 'meeting:prompt',
    MeetingRespond: 'meeting:respond',
    PhonePair: 'phone:pair',
    PhoneCancelPairing: 'phone:cancelPairing',
    PhoneDisconnect: 'phone:disconnect',
    DbStatus: 'db:status',
    DocsList: 'docs:list',
    DocsSetProfile: 'docs:setProfile',
    DocsClearProfile: 'docs:clearProfile',
    DocsAdd: 'docs:add',
    DocsDelete: 'docs:delete',
    ClipboardWriteText: 'clipboard:writeText',
    StealthRunCaptureTest: 'stealth:runCaptureTest',
    WindowOpenSettings: 'window:openSettings',
    WindowOpenGallery: 'window:openGallery',
    OverlaySetCollapsed: 'overlay:setCollapsed',
    OverlayGetOpacity: 'overlay:getOpacity',
    OverlaySetOpacity: 'overlay:setOpacity',
    ScreenshotCapture: 'screenshot:capture',
    ListeningGet: 'listening:get',
    HomeSessions: 'home:sessions',
    DiagnosticsLatency: 'diagnostics:latency',
    DiagnosticsMeasureProviders: 'diagnostics:measureProviders',
    VoiceProfile: 'voice:profile',
    AudioTestRecord: 'audio:testRecord',
    PrivacyDeleteAll: 'privacy:deleteAll',
    SettingsExport: 'settings:export',
    SettingsReset: 'settings:reset',
    AppOpenLogs: 'app:openLogs',
    ProvidersList: 'providers:list',
    ProvidersCheck: 'providers:check',
    HomeCompanies: 'home:companies',
    JdImport: 'jd:import',
    JdAnalyze: 'jd:analyze',
    PrepStart: 'prep:start',
    PrepStatus: 'prep:status',
    ResumesList: 'resumes:list',
    ResumesParse: 'resumes:parse',
    ResumesCreate: 'resumes:create',
    ResumesReanalyse: 'resumes:reanalyse',
    ResumesUpdate: 'resumes:update',
    ResumesDuplicate: 'resumes:duplicate',
    ResumesDelete: 'resumes:delete',
    ResumesSetDefault: 'resumes:setDefault',
    HomeCreateSession: 'home:createSession',
    HomeStartSession: 'home:startSession',
    HomeUpdateSession: 'home:updateSession',
    HomeGetSession: 'home:getSession',
    WindowOpenHome: 'window:openHome',
    WindowOpenWizard: 'window:openWizard',
    WindowOpenReport: 'window:openReport',
    ListeningSet: 'listening:set',
    DevMockAnswers: 'dev:mockAnswers',
    DevMockAnswersGet: 'dev:mockAnswersGet',
    AssistRate: 'assist:rate',
    OverlaySetTall: 'overlay:setTall',
    OverlaySetWidth: 'overlay:setWidth',
    OverlayGetWidth: 'overlay:getWidth',
    OverlaySnapUnderWebcam: 'overlay:snapUnderWebcam',
    OverlayTopBarHover: 'overlay:topBarHover',
    WindowCloseSelf: 'window:closeSelf'
  },
  events: {
    AudioControl: 'audio:control',
    AudioMicStateChanged: 'audio:micStateChanged',
    AudioSourcesChanged: 'audio:sourcesChanged',
    AudioEchoChanged: 'audio:echoChanged',
    ListeningChanged: 'listening:changed',
    HomeChanged: 'home:changed',
    ResumesChanged: 'resumes:changed',
    PrepProgress: 'prep:progress',
    SettingsChanged: 'settings:changed',
    OverlayStatusChanged: 'overlay:statusChanged',
    OverlayClickThroughChanged: 'overlay:clickThroughChanged',
    OverlayFocusChanged: 'overlay:focusChanged',
    OverlayStealthMarker: 'overlay:stealthMarker',
    OverlayToast: 'overlay:toast',
    SessionStarted: 'session:started',
    TranscriptStatus: 'transcript:status',
    SttTestProgress: 'stt:testProgress',
    AssistQuestionDetected: 'assist:questionDetected',
    OverlayFocusAsk: 'overlay:focusAsk',
    AttachmentsChanged: 'attachments:changed',
    DocsChanged: 'docs:changed',
    CloudState: 'cloud:state',
    ShortcutAction: 'shortcut:action',
    ShortcutsChanged: 'shortcuts:changed',
    ProvidersHealthChanged: 'providers:healthChanged',
    TermsChanged: 'terms:changed',
    TermsClipboard: 'terms:clipboard',
    PhoneChanged: 'phone:changed',
    ContextChanged: 'context:changed',
    ReportChanged: 'report:changed',
    PracticeChanged: 'practice:changed',
    MeetingPromptChanged: 'meeting:promptChanged'
  }
} as const

export type IpcInvokeChannel = (typeof IpcChannels.invoke)[keyof typeof IpcChannels.invoke]
export type IpcEventChannel = (typeof IpcChannels.events)[keyof typeof IpcChannels.events]

/** Request (renderer -> main) and response (main -> renderer) payloads per invoke channel. */
export interface IpcInvokeMap {
  /** Audio worker -> main: one 100 ms PCM16 chunk. Only accepted from the audio worker page. */
  /** Opens a MessagePort stream to this window (audio, transcript, assist): src/shared/streams.ts. */
  'stream:open': { request: { name: StreamName }; response: void }
  /** Audio worker -> main: capture started, stopped or failed. Audio worker page only. */
  'audio:status': { request: CaptureStatus; response: void }
  'audio:getMicState': { request: void; response: MicState }
  /** Per-source state for the overlay's source buttons (capturing / reconnecting / muted / off). */
  'audio:getSources': { request: void; response: AudioSourceStates }
  /** Whether the mic is currently picking up the speakers ("use headphones"). */
  'audio:getEcho': { request: void; response: EchoState }
  /** Mute or unmute system audio or the mic. */
  'audio:setMuted': {
    request: { source: AudioSource; muted: boolean }
    response: AudioSourceStates
  }
  /** Mute releases the microphone entirely; unmute reopens it. */
  'audio:setMicMuted': { request: { muted: boolean }; response: MicState }
  /** Writes the debug recorder's last 30 s of each stream to WAV files in the logs folder. */
  'audio:saveDebugRecording': { request: void; response: DebugRecordingResult }
  'app:getVersion': { request: void; response: { version: string } }
  'app:getInfo': { request: void; response: AppInfo }
  'app:quit': { request: void; response: void }
  /**
   * API keys. The renderer can store, check, delete and test keys but never read one:
   * responses carry only KeyStatus (has key + masked hint) or a test result.
   */
  'keys:set': { request: { provider: KeyProvider; key: string }; response: KeyStatus }
  'keys:has': { request: { provider: KeyProvider }; response: KeyStatus }
  'keys:delete': { request: { provider: KeyProvider }; response: KeyStatus }
  /** Makes a minimal real API call with the saved key. */
  'keys:test': { request: { provider: KeyProvider }; response: KeyTestResult }
  'overlay:hide': { request: void; response: void }
  /** Makes the overlay focusable and focuses it (the Ask box was clicked). */
  'overlay:requestFocus': { request: void; response: { focused: boolean } }
  /** Makes the overlay non-focusable again; `restore` gives focus back to the previous app. */
  'overlay:releaseFocus': { request: { restore: boolean }; response: void }
  'settings:get': { request: void; response: AppSettings }
  'settings:update': { request: AppSettingsPatch; response: AppSettings }
  'shortcuts:get': { request: void; response: ShortcutsState }
  /** Rejects if a binding is invalid or used by another action. */
  'shortcuts:update': { request: ShortcutBindingsPatch; response: ShortcutsState }
  'shortcuts:reset': { request: void; response: ShortcutsState }
  /** Pauses all global shortcuts while the settings page records a new key combination. */
  'shortcuts:setRecording': { request: { recording: boolean }; response: void }
  'stealth:getInfo': { request: void; response: StealthInfo }
  /** The current session's transcript and status (e.g. after the overlay reloads). */
  /** Records 10 s from the mic with the selected provider; returns transcript and latency. */
  'stt:runTest': { request: void; response: SttTestResult }
  /** Model ids the provider's API lists for the saved key (live call, main process). */
  'llm:listModels': { request: { provider: LlmProviderId }; response: LlmModelList }
  /** Tokens in/out per LLM request in this session, oldest first. */
  'llm:getUsage': { request: void; response: LlmUsageEntry[] }
  /**
   * Answers the conversation (last ~60 s). `question`: typed in the Ask box ('ask', default)
   * or a detected question the user clicked ('detected'). Returns the new answer's id.
   */
  'assist:run': {
    request: { question?: string | undefined; source?: 'ask' | 'detected' | undefined }
    response: { id: string }
  }
  /**
   * Chat (Ctrl+Shift+Space): a message to the assistant, answered with the whole session, the
   * profile, session plan and documents, the files attached, and the answer on screen.
   */
  'assist:chat': {
    request: { message: string; onScreenId?: string | undefined }
    response: { id: string }
  }
  /** Cancels the answer in progress. */
  'assist:stop': { request: void; response: void }
  /** Re-answers from the same transcript snapshot; id null if the length can't step further. */
  'assist:regenerate': {
    request: { id: string; adjust?: RegenerateAdjust | undefined }
    response: { id: string | null }
  }
  /** Overlay -> main: the answer's first line was painted at `at` (ms since epoch). */
  'assist:rendered': { request: { id: string; at: number }; response: void }
  /** Runs a quick action by id (the built-in "ask" is handled by the overlay). */
  'assist:runAction': { request: { id: string }; response: { id: string | null } }
  /** Overlay -> main: a dropped file (image, PDF or code/text). Rejects with a user message. */
  'attachments:add': { request: { name: string; data: Uint8Array }; response: AttachmentInfo }
  'attachments:remove': { request: { id: string }; response: void }
  /** Files waiting for the next request. */
  'attachments:list': { request: void; response: AttachmentInfo[] }
  /** Region layer -> main: the dragged rectangle, or null for the full screen (Esc). */
  'screenshot:selection': { request: { rect: ScreenRect | null }; response: void }
  /** Starts a session from the New session form (documents are parsed in main). */
  'session:start': { request: { setup: SessionSetup; files: SessionFile[] }; response: SessionInfo }
  'session:get': { request: void; response: SessionInfo }
  /** CallPilot cloud account (no tokens ever reach a window). */
  'cloud:getState': { request: void; response: CloudState }
  /** Opens the browser sign-in; it returns via callpilot://auth?token=<one-time code>. */
  'cloud:signIn': { request: void; response: void }
  'cloud:signOut': { request: void; response: CloudState }
  /** Plan, credits, 30-day usage and prices. */
  'cloud:account': { request: void; response: AccountResponse }
  /** Opens the hosted checkout (Stripe or Razorpay) in the browser. */
  'cloud:checkout': { request: CheckoutBody; response: void }
  'cloud:setAutoExtend': { request: { enabled: boolean }; response: void }
  /** Spends one credit for 60 more minutes of the current listening session. */
  'cloud:extend': { request: void; response: HeartbeatResponse }
  /** Ends the session: a new one starts, AI notes are written and saved. */
  'session:end': { request: void; response: SessionEndResult }
  /** Past sessions, newest first; `query` searches titles, companies, notes and transcripts. */
  'history:list': { request: { query: string }; response: SessionSummary[] }
  'history:detail': { request: { id: string }; response: SessionDetail }
  /** Rewrites a saved answer in the Report (the edit also teaches the voice profile). */
  'history:editAnswer': { request: { id: string; answer: string }; response: void }
  /** Deletes a session with its transcript, answers, documents, chunks and screenshots. */
  'history:delete': { request: { id: string }; response: void }
  /** A session as Markdown (copy to clipboard). */
  'history:markdown': { request: { id: string }; response: string }
  'history:exportMarkdown': { request: { id: string }; response: { saved: boolean } }
  /** `html` is the session rendered from its Markdown; printed with JavaScript off. */
  'history:exportPdf': { request: { id: string; html: string }; response: { saved: boolean } }
  /** Uses a playbook (mode, answer style, quick-action bar, instructions); null stops. */
  'playbooks:use': { request: { id: string | null }; response: AppSettings }
  /** Saves a playbook as a JSON file (save dialog). */
  'playbooks:export': { request: { id: string }; response: { saved: boolean } }
  /** Opens a playbook JSON file and adds it; null when cancelled. Rejects with a reason. */
  'playbooks:import': { request: void; response: Playbook | null }
  /** The current term chips (the overlay asks once when it loads). */
  'terms:get': { request: void; response: { chips: TermChip[] } }
  /** The Context tab's pack and the pinned story. */
  'context:get': { request: void; response: ContextState }
  /** Makes the pack (once per session; `force` makes it again). */
  'context:generate': { request: { force?: boolean | undefined }; response: ContextState }
  /** Pins a story to the next answer (null unpins). */
  'context:pinStory': { request: { id: string | null }; response: ContextState }
  /** Session Report: the session, the report (or its status) and the HubSpot sync. */
  'report:get': { request: { id: string }; response: ReportBundle }
  /** Makes (or remakes) the report in the background; report:changed when it's done. */
  'report:generate': { request: { id: string }; response: void }
  /** Saves a saved answer into the answer bank (matched in later sessions). */
  'report:saveToBank': { request: { answerId: string }; response: { bankId: string } }
  'report:removeFromBank': { request: { answerId: string }; response: void }
  /** Practice (Home): the running mock interview, or idle. */
  'practice:get': { request: void; response: PracticeState }
  /** Starts a mock interview from a session's company, role and job description. */
  'practice:start': { request: PracticeStartInput; response: PracticeState }
  /**
   * The Practice page's part: a line was spoken (`id`, when it started), Done answering, Repeat,
   * Skip, or Try again after an error.
   */
  'practice:step': {
    request: {
      step: 'spoken' | 'done' | 'repeat' | 'skip' | 'retry'
      id?: string | undefined
      startedAt?: number | undefined
    }
    response: void
  }
  /** Ends the practice: the session ends and its report opens. */
  'practice:end': { request: void; response: void }
  /** OpenAI text-to-speech for the interviewer: MP3 bytes. */
  'practice:speak': { request: { text: string; voice: OpenAiVoice }; response: Uint8Array }
  /** Meeting detection: what the meeting prompt shows (null: nothing). */
  'meeting:prompt': { request: void; response: MeetingPrompt | null }
  /** The prompt's buttons: start (with a ready session, or none), not now, end session, keep going. */
  'meeting:respond': {
    request: { action: 'start' | 'dismiss' | 'end' | 'keep'; sessionId?: string | undefined }
    response: void
  }
  /** Sales sessions: a note and tasks on the HubSpot contact and/or deal. */
  'report:hubspotSync': {
    request: { id: string; email: string; dealId: string; force?: boolean | undefined }
    response: HubSpotSyncInfo
  }
  /** Phone link: devices connected, and the QR code while pairing. */
  'phone:status': { request: void; response: PhoneStatus }
  /** Starts the phone link (if needed) and makes a new one-time QR code. */
  'phone:pair': { request: void; response: PhoneStatus }
  /** Closes the QR code (its token stops working); connected phones stay. */
  'phone:cancelPairing': { request: void; response: PhoneStatus }
  /** Disconnects every phone, revokes their keys and stops the server. */
  'phone:disconnect': { request: void; response: PhoneStatus }
  /** 1–2 lines on a term chip or copied text, and how it relates to the user's experience. */
  'terms:explain': {
    request: { term: string; context?: string | undefined }
    response: TermExplanation
  }
  /** Whether session history can be saved (MongoDB connection). */
  'db:status': { request: void; response: DbStatus }
  /** Profile and documents (names and sizes only, never their text). */
  'docs:list': { request: void; response: KnowledgeInfo }
  /** "My profile / resume": parsed, summarised to ≤1,500 tokens if longer, always in prompts. */
  'docs:setProfile': { request: DocumentInput; response: KnowledgeInfo }
  'docs:clearProfile': { request: void; response: KnowledgeInfo }
  /** A document for every session: chunked and embedded for search. */
  'docs:add': { request: DocumentInput; response: KnowledgeInfo }
  'docs:delete': { request: { id: string }; response: KnowledgeInfo }
  /** Opens the saved-screenshots folder in Explorer. */
  'screenshot:openFolder': { request: void; response: void }
  /** This session's answers, oldest first (e.g. after the overlay reloads). */
  'assist:getHistory': { request: void; response: AnswerEntry[] }
  /** Writes text to the clipboard (renderers have no clipboard permission). */
  'clipboard:writeText': { request: { text: string }; response: void }
  'transcript:get': {
    request: void
    response: { segments: TranscriptSegment[]; status: TranscriptionStatus }
  }
  /** Captures the screen with and without the overlay and checks it is invisible. */
  'stealth:runCaptureTest': { request: void; response: CaptureTestResult }
  'window:openSettings': { request: void; response: void }
  /** Dev only: opens the component gallery (fails in packaged builds). */
  'window:openGallery': { request: void; response: void }
  /** Collapse the overlay to its top bar (true) or expand it. Returns the new state. */
  'overlay:setCollapsed': { request: { collapsed: boolean }; response: boolean }
  'overlay:getOpacity': { request: void; response: number }
  /** Sets the overlay's opacity (0.3 to 1). Returns the value applied. */
  'overlay:setOpacity': { request: { opacity: number }; response: number }
  /** Same as the Screenshot shortcut: capture (region or screen) and ask about it. */
  'screenshot:capture': { request: void; response: void }
  'listening:get': { request: void; response: boolean }
  /** Home > Resumes; null = no database configured. */
  'resumes:list': { request: void; response: Resume[] | null }
  /** Step 1 of an upload: the text parsed from the file, for review. */
  'resumes:parse': {
    request: { name: string; data: Uint8Array }
    response: { fileName: string; fileType: Resume['fileType']; text: string }
  }
  /** Step 2: save the reviewed text and let the AI extract the profile. */
  'resumes:create': {
    request: { fileName: string; fileType: Resume['fileType']; text: string }
    response: Resume
  }
  'resumes:reanalyse': { request: { id: string }; response: Resume }
  'resumes:update': { request: { id: string; patch: ResumePatch }; response: Resume }
  'resumes:duplicate': { request: { id: string }; response: Resume }
  'resumes:delete': { request: { id: string }; response: void }
  'resumes:setDefault': { request: { id: string }; response: void }
  /** Settings > Speed > Diagnostics: p50/p95 per stage (last 50 answers), warm TTFT, tips. */
  'diagnostics:latency': { request: void; response: LatencyDiagnostics }
  /** Measures every configured LLM provider's warm time to first token, then as above. */
  'diagnostics:measureProviders': { request: void; response: LatencyDiagnostics }
  /** Settings > Profiles & Voice: 👍 / 👎 counts, the latest ratings, learned preferences. */
  'voice:profile': { request: void; response: VoiceProfileView }
  /** Settings > Audio: records a source for a few seconds and returns a WAV file. */
  'audio:testRecord': { request: { source: AudioSource; seconds: number }; response: Uint8Array }
  /** Settings > Privacy: deletes all saved data (sessions, resumes, screenshots...). */
  'privacy:deleteAll': { request: { confirm: 'DELETE' }; response: { deleted: number } }
  /** Writes the settings (no keys) to Downloads; returns the file path. */
  'settings:export': { request: void; response: string }
  'settings:reset': { request: void; response: void }
  'app:openLogs': { request: void; response: void }
  /** Every provider (capabilities, models), whether it has a key, and its health. */
  'providers:list': { request: void; response: ProvidersState }
  /** Pings every configured provider now. */
  'providers:check': { request: void; response: ProvidersState }
  /** Companies from earlier sessions, for the wizard's autocomplete. */
  'home:companies': { request: void; response: { company: string; domain: string }[] }
  /** Fetches a job page and returns its readable text. */
  'jd:import': { request: { url: string }; response: { title: string; text: string } }
  /** The AI's analysis of a job description. */
  'jd:analyze': { request: { text: string }; response: JdAnalysis }
  /** Starts prep pack generation for a saved session (wizard step 3 done). */
  'prep:start': { request: { sessionId: string }; response: PrepProgress }
  'prep:status': { request: { sessionId: string }; response: PrepProgress | null }
  /** Home > Sessions: ready, live and recent past sessions; null = no database configured. */
  'home:sessions': { request: void; response: HomeSession[] | null }
  /** Saves a planned session ("Ready to start"). */
  'home:createSession': { request: PlannedSessionInput; response: { id: string } }
  /** Starts a planned session: it becomes the current one and listening starts. */
  'home:startSession': { request: { id: string }; response: void }
  /** Edits a planned session (wizard). */
  'home:updateSession': { request: { id: string; input: PlannedSessionInput }; response: void }
  'home:getSession': { request: { id: string }; response: PlannedSessionInput | null }
  'window:openHome': { request: void; response: void }
  'window:openWizard': { request: { sessionId?: string | undefined }; response: void }
  'window:openReport': { request: { sessionId: string }; response: void }
  /** Dev only: start / stop the mock conversation (fails in packaged builds). */
  /** Dev only: canned answers streamed token by token instead of the AI provider. */
  'dev:mockAnswers': { request: { on: boolean }; response: boolean }
  'dev:mockAnswersGet': { request: void; response: boolean }
  /** 👍 (1) / 👎 (-1) / none (null) on an answer, saved for the voice profile. */
  'assist:rate': { request: { id: string; rating: 1 | -1 | null }; response: void }
  /** Pop-out: the overlay grows to 70% of the screen height (true) or back. */
  'overlay:setTall': { request: { tall: boolean }; response: boolean }
  /** Width presets (Compact 560 / Normal 760 / Wide 960). Returns the width applied. */
  'overlay:setWidth': { request: { width: number }; response: number }
  'overlay:getWidth': { request: void; response: number }
  /** Top-centre of the screen with the camera, so your eyes stay near the lens. */
  'overlay:snapUnderWebcam': { request: void; response: void }
  /** Click-through: the pointer entered / left the top bar (it stays clickable). */
  'overlay:topBarHover': { request: { hover: boolean }; response: void }
  /** Start / pause (false) / resume listening. Starting after End opens a new session. */
  'listening:set': { request: { listening: boolean }; response: boolean }
  'window:closeSelf': { request: void; response: void }
}

/** Payloads for main -> renderer push events. */
export interface IpcEventMap {
  /** Main -> audio worker: start or stop capture. */
  'audio:control': AudioControl
  /** Main -> overlay: mic enabled/muted changed (mute button). */
  'audio:micStateChanged': MicState
  /** Main -> windows: a source started, stopped, was muted or is reconnecting. */
  'audio:sourcesChanged': AudioSourceStates
  /** Main -> windows: the mic started or stopped mirroring the speakers (echo guard). */
  'audio:echoChanged': EchoState
  /** Main -> windows: listening started, paused or stopped. */
  'listening:changed': { listening: boolean }
  /** Main -> windows: a session was planned, started or ended (Home refreshes). */
  'home:changed': Record<string, never>
  /** Main -> windows: a resume was added, changed or removed. */
  'resumes:changed': Record<string, never>
  /** Main -> windows: prep pack progress for a session. */
  'prep:progress': PrepProgress
  /** Sent to every window after settings change. */
  'settings:changed': AppSettings
  /** Sent to the overlay when the assistant's status changes. */
  'overlay:statusChanged': { status: OverlayStatus }
  'overlay:clickThroughChanged': { enabled: boolean }
  /** The overlay gained or lost keyboard focus (e.g. the user clicked another app). */
  'overlay:focusChanged': { focused: boolean }
  /** Fill the overlay with the magenta capture-test marker. */
  'overlay:stealthMarker': { visible: boolean }
  /** Show a short message in the overlay toast (e.g. after a tray action). */
  /** `tone: 'warning'` shows it amber (e.g. a speech-to-text failover). */
  'overlay:toast': { text: string; tone?: 'info' | 'warning' | undefined }
  /** A new session began: the overlay should clear the previous one. */
  'session:started': SessionInfo
  /** A transcript segment was added/changed/removed, or the transcript was reset. */
  'transcript:status': TranscriptionStatus
  /** Main -> settings: live progress of the transcription test. */
  'stt:testProgress': SttTestProgress
  /** Main -> overlay: Them asked a question (cleaned text). */
  'assist:questionDetected': DetectedQuestion
  /** Main -> overlay: focus the Ask box (the "Ask…" quick action's shortcut). */
  'overlay:focusAsk': Record<string, never>
  /** Main -> overlay: the files waiting for the next request changed. */
  'attachments:changed': AttachmentInfo[]
  /** Main -> windows: the profile or documents changed (or finished indexing). */
  'docs:changed': KnowledgeInfo
  /** Main -> windows: cloud sign-in or credits changed. */
  'cloud:state': CloudState
  /** Sent to the overlay each time a global shortcut fires. */
  'shortcut:action': ShortcutActionEvent
  /** Sent to every window when bindings or registration status change. */
  'shortcuts:changed': ShortcutsState
  /** After each health round (every 60 s while listening). */
  'providers:healthChanged': ProvidersState
  /** Main -> overlay: the term chips from Them's speech changed (most recent first). */
  'terms:changed': { chips: TermChip[] }
  /** Main -> overlay: the user copied a word or short phrase (clipboard helper on). */
  'terms:clipboard': { text: string; at: number }
  /** Main -> windows: a phone connected / disconnected, or the QR code changed. */
  'phone:changed': PhoneStatus
  /** Main -> windows: the Context pack is loading / ready / failed, or the pin changed. */
  'context:changed': ContextState
  /** Main -> windows: a session's report started, finished or failed, or was synced. */
  'report:changed': { sessionId: string }
  /** Main -> windows: the practice interview's state changed. */
  'practice:changed': PracticeState
  /** Main -> meeting prompt: a new prompt (another meeting started or ended). */
  'meeting:promptChanged': MeetingPrompt
}

export type IpcRequest<C extends IpcInvokeChannel> = IpcInvokeMap[C]['request']
export type IpcResponse<C extends IpcInvokeChannel> = IpcInvokeMap[C]['response']
export type IpcEventPayload<C extends IpcEventChannel> = IpcEventMap[C]

/** `invoke(channel)` for channels without a payload, `invoke(channel, payload)` otherwise. */
export type IpcInvokeArgs<C extends IpcInvokeChannel> = [IpcRequest<C>] extends [void]
  ? [payload?: undefined]
  : [payload: IpcRequest<C>]

export type IpcEventListener<C extends IpcEventChannel> = (payload: IpcEventPayload<C>) => void

/** The API the preload exposes as `window.callpilot`. */
export interface CallPilotBridge {
  invoke<C extends IpcInvokeChannel>(channel: C, ...args: IpcInvokeArgs<C>): Promise<IpcResponse<C>>
  /** Subscribe to a main -> renderer event. Returns an unsubscribe function. */
  on<C extends IpcEventChannel>(channel: C, listener: IpcEventListener<C>): () => void
  off<C extends IpcEventChannel>(channel: C, listener: IpcEventListener<C>): void
  /** High-frequency stream over a MessagePort (audio frames, transcript, answer tokens). */
  stream<N extends StreamName>(name: N): RendererStream<N>
}

export const INVOKE_CHANNELS: readonly IpcInvokeChannel[] = Object.values(IpcChannels.invoke)
export const EVENT_CHANNELS: readonly IpcEventChannel[] = Object.values(IpcChannels.events)

export function isInvokeChannel(value: unknown): value is IpcInvokeChannel {
  return typeof value === 'string' && (INVOKE_CHANNELS as readonly string[]).includes(value)
}

export function isEventChannel(value: unknown): value is IpcEventChannel {
  return typeof value === 'string' && (EVENT_CHANNELS as readonly string[]).includes(value)
}

// Compile-time guards: the payload maps must cover exactly the channels in IpcChannels.
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const invokeMapIsExhaustive: Exact<keyof IpcInvokeMap, IpcInvokeChannel> = true
const eventMapIsExhaustive: Exact<keyof IpcEventMap, IpcEventChannel> = true
void invokeMapIsExhaustive
void eventMapIsExhaustive
