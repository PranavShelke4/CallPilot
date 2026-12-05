/**
 * Settings (980 x 680): a sidebar of sections with a search box on top. Searching filters the
 * settings of every section and highlights the matches. Every row has a one-line description;
 * changes save at once and show a small "Saved" toast. No modal dialogs: destructive actions
 * confirm in place.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CODING_LANGUAGE_LABELS, CODING_LANGUAGES } from '@shared/coding'
import { OVERLAY_FONT_SIZE, OVERLAY_OPACITY } from '@shared/tokens'
import type { AppInfo, AppSettings, AppSettingsPatch } from '@shared/types'
import { PillButton, Segmented, Select, SidebarNav, Toggle, cx } from '@ui'
import { bridge } from '../lib/bridge'
import { useSettingsAppearance } from '../lib/useSettingsAppearance'
import { useAppInfoStore } from '../stores/appInfo'
import { useSettingsStore } from '../stores/settings'
import { AccountTab } from './AccountTab'
import { ApiKeysSection } from './ApiKeysSection'
import { AudioSection } from './AudioSection'
import {
  Highlight,
  InlineConfirm,
  LegacyToggle,
  SavedToast,
  SectionIcon,
  SettingRow,
  Slider
} from './controls'
import { matches, searchWords } from './search'
import { KnowledgeSection } from './KnowledgeSection'
import {
  AudioMeters,
  AudioTest,
  DaysField,
  UsdField,
  DepthControl,
  FastLane,
  FormatControl,
  LatencyDiagnostics,
  OverlayPreview,
  PhraseList,
  QualityLane,
  SampleAnswer,
  ToneControl,
  VoiceProfileSummary,
  WidthPresetControl
} from './panels'
import { errorText, MAX_LENGTH_OPTIONS } from './settingsLib'
import { PlaybooksSection } from './PlaybooksSection'
import { QuickActionsSection } from './QuickActionsSection'
import { notifySaved } from './saved'
import { SessionHistory } from './SessionHistory'
import { ShortcutsSection } from './ShortcutsSection'
import { StealthSettings } from './StealthSettings'
import { StealthTestPage } from './StealthTestPage'
import { TranscriptionSection } from './TranscriptionSection'
import { describeTurnSensitivity } from '@shared/stt'

const SECTIONS = [
  { id: 'account', label: 'Account' },
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'audio', label: 'Audio' },
  { id: 'transcription', label: 'Transcription' },
  { id: 'ai', label: 'AI & Answers' },
  { id: 'speed', label: 'Speed' },
  { id: 'keys', label: 'Providers & Keys' },
  { id: 'voice', label: 'Profiles & Voice' },
  { id: 'playbooks', label: 'Playbooks' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'stealth', label: 'Stealth' },
  { id: 'advanced', label: 'Advanced' },
  { id: 'about', label: 'About' }
] as const
type SectionId = (typeof SECTIONS)[number]['id']

interface Ctx {
  s: AppSettings
  save: (patch: AppSettingsPatch) => Promise<void>
  info: AppInfo | null
  version: string | null
}

interface Row {
  id: string
  section: SectionId
  label: string
  description: string
  /** Extra search words (the controls' contents). */
  keywords?: string
  layout?: 'inline' | 'block'
  render: (ctx: Ctx) => ReactNode
}

/** An older settings panel shown inside a block row (its own card frame and title hidden). */
function Embedded({ children }: { children: ReactNode }) {
  return (
    <div className="[&>section]:rounded-none [&>section]:border-0 [&>section]:bg-transparent [&>section]:p-0 [&>section>h2]:hidden [&>section>h2+p]:hidden">
      {children}
    </div>
  )
}

const percent = (v: number) => `${Math.round(v * 100)}%`

const ROWS: Row[] = [
  // Account
  {
    id: 'account',
    section: 'account',
    label: 'Account and plan',
    description: 'Sign-in status, your plan and remaining credits, or your own API keys.',
    keywords: 'login sign in plan credits usage cloud upgrade billing',
    layout: 'block',
    render: ({ s, save }) => (
      <Embedded>
        <AccountTab settings={s} update={save} />
      </Embedded>
    )
  },
  // General
  {
    id: 'launchAtStartup',
    section: 'general',
    label: 'Launch at startup',
    description: 'Start CallPilot in the tray when you sign in to Windows.',
    keywords: 'boot login autostart tray',
    render: ({ s, save, info }) => (
      <span className="inline-flex items-center gap-3">
        {info && !info.packaged && (
          <span className="text-caption text-warning">Installed app only</span>
        )}
        <Toggle
          checked={s.launchAtStartup}
          onChange={(launchAtStartup) => void save({ launchAtStartup })}
        />
      </span>
    )
  },
  {
    id: 'appLanguage',
    section: 'general',
    label: 'App language',
    description: 'Language of CallPilot’s own screens. More languages are coming.',
    keywords: 'locale english interface',
    render: () => (
      <Select
        label="App language"
        value="en"
        options={[{ value: 'en', label: 'English' }]}
        onChange={() => {}}
      />
    )
  },
  {
    id: 'updates',
    section: 'general',
    label: 'Updates',
    description: 'New versions arrive as a new installer; automatic updates are coming.',
    keywords: 'version upgrade update check',
    render: ({ version }) => (
      <span className="text-label text-muted tabular-nums">Version {version ?? '-'}</span>
    )
  },
  {
    id: 'meetingDetection',
    section: 'general',
    label: 'Detect meetings',
    description:
      'Every 5 s, CallPilot checks window titles for a Zoom, Teams or Webex meeting, or a Google Meet tab in Chrome or Edge, and offers to start a session (and to end it afterwards). Titles are checked on this computer; nothing is sent.',
    keywords: 'zoom teams webex google meet auto detect call start prompt',
    render: ({ s, save }) => (
      <Toggle
        checked={s.meetingDetection}
        onChange={(meetingDetection) => void save({ meetingDetection })}
      />
    )
  },
  {
    id: 'screenshotSelectRegion',
    section: 'general',
    label: 'Screenshots: drag a region first',
    description: 'Screenshot and ask lets you pick an area (Esc = full screen). Off: full display.',
    keywords: 'screenshot capture region area',
    render: ({ s, save }) => (
      <Toggle
        checked={s.screenshotSelectRegion}
        onChange={(screenshotSelectRegion) => void save({ screenshotSelectRegion })}
      />
    )
  },
  // Appearance
  {
    id: 'preview',
    section: 'appearance',
    label: 'Live preview',
    description: 'How the overlay looks with the settings below. It updates as you change them.',
    keywords: 'overlay preview',
    layout: 'block',
    render: ({ s }) => <OverlayPreview settings={s} />
  },
  {
    id: 'theme',
    section: 'appearance',
    label: 'Theme',
    description: 'Dark, light, or follow Windows.',
    keywords: 'dark light system colour color mode',
    render: ({ s, save }) => (
      <Segmented
        label="Theme"
        size="sm"
        options={[
          { value: 'system', label: 'System' },
          { value: 'dark', label: 'Dark' },
          { value: 'light', label: 'Light' }
        ]}
        value={s.theme}
        onChange={(theme) => void save({ theme })}
      />
    )
  },
  {
    id: 'overlayFontSize',
    section: 'appearance',
    label: 'Text size',
    description: 'Answer and transcript text in the overlay; the rest scales with it.',
    keywords: 'font size larger smaller zoom',
    render: ({ s, save }) => (
      <Slider
        label="Text size"
        min={OVERLAY_FONT_SIZE.min}
        max={OVERLAY_FONT_SIZE.max}
        step={1}
        value={s.overlayFontSize}
        format={(v) => `${v} px`}
        onChange={(overlayFontSize) => void save({ overlayFontSize })}
      />
    )
  },
  {
    id: 'overlayOpacity',
    section: 'appearance',
    label: 'Opacity',
    description: 'How solid the overlay panels are; 100% is fully solid.',
    keywords: 'transparency see through glass',
    render: ({ s, save }) => (
      <Slider
        label="Opacity"
        min={OVERLAY_OPACITY.min}
        max={OVERLAY_OPACITY.max}
        step={0.05}
        value={s.overlayOpacity}
        format={percent}
        onChange={(overlayOpacity) => void save({ overlayOpacity })}
      />
    )
  },
  {
    id: 'width',
    section: 'appearance',
    label: 'Width',
    description: 'Overlay width preset; it stays centred where it is. Drag its edge for any size.',
    keywords: 'size narrow wide compact standard',
    render: () => <WidthPresetControl />
  },
  // Shortcuts
  {
    id: 'shortcuts',
    section: 'shortcuts',
    label: 'Keyboard shortcuts',
    description: 'Click a shortcut, then press the new keys. Conflicts are flagged in red.',
    keywords:
      'hotkey keys recorder conflict reset defaults hide show answer screenshot move click-through opacity',
    layout: 'block',
    render: ({ info }) => (
      <Embedded>
        <ShortcutsSection platform={info?.platform ?? 'win32'} />
      </Embedded>
    )
  },
  // Audio
  {
    id: 'audioDevices',
    section: 'audio',
    label: 'Devices',
    description: 'Them is your system audio (the call); Me is the microphone you pick.',
    keywords: 'microphone mic device input system audio capture debug buffer',
    layout: 'block',
    render: ({ s, save }) => (
      <Embedded>
        <AudioSection settings={s} update={save} Toggle={LegacyToggle} />
      </Embedded>
    )
  },
  {
    id: 'meters',
    section: 'audio',
    label: 'Live levels',
    description: 'Them and Me meters; they move while listening or during a test.',
    keywords: 'level meter volume',
    render: () => <AudioMeters />
  },
  {
    id: 'audioTest',
    section: 'audio',
    label: 'Test 10 s',
    description: 'Record 10 seconds of one source and play it back (stop listening first).',
    keywords: 'record playback check microphone',
    layout: 'block',
    render: () => <AudioTest />
  },
  // Transcription
  {
    id: 'transcription',
    section: 'transcription',
    label: 'Provider, language and vocabulary',
    description: 'Which speech-to-text service runs, its language, and names to recognise.',
    keywords: 'deepgram assemblyai stt speech language vocabulary keyterms custom words',
    layout: 'block',
    render: ({ s, save }) => (
      <Embedded>
        <TranscriptionSection settings={s} update={save} />
      </Embedded>
    )
  },
  {
    id: 'turnSensitivity',
    section: 'transcription',
    label: 'Turn sensitivity',
    description:
      'How sure speech-to-text must be that they finished before their turn ends. Higher reacts ' +
      'sooner but may cut them off; lower waits for longer pauses. Shown as Deepgram Flux’s ' +
      'end-of-turn threshold · the pause other providers need. Applies while listening.',
    keywords: 'silence pause endpointing turn detection eot threshold end of turn flux eager',
    render: ({ s, save }) => (
      <Slider
        label="Turn sensitivity"
        min={0}
        max={1}
        step={0.05}
        value={s.turnSensitivity}
        format={describeTurnSensitivity}
        valueClassName="w-28"
        onChange={(turnSensitivity) => void save({ turnSensitivity })}
      />
    )
  },
  {
    id: 'ignoreSmallTalk',
    section: 'transcription',
    label: 'Ignore small talk',
    description: 'Don’t treat greetings and call logistics (“How are you?”) as questions.',
    keywords: 'question detection greeting',
    render: ({ s, save }) => (
      <Toggle
        checked={s.ignoreSmallTalk}
        onChange={(ignoreSmallTalk) => void save({ ignoreSmallTalk })}
      />
    )
  },
  // AI & Answers
  {
    id: 'qualityLane',
    section: 'ai',
    label: 'Quality lane',
    description: 'The provider and model that write your answers.',
    keywords: 'model provider anthropic claude openai gpt gemini llm',
    render: (c) => <QualityLane settings={c.s} save={c.save} />
  },
  {
    id: 'fastLane',
    section: 'ai',
    label: 'Fast lane',
    description: 'Quick calls (is this a question?, warm-up); a small model keeps them fast.',
    keywords: 'model provider fast haiku flash',
    render: (c) => <FastLane settings={c.s} save={c.save} />
  },
  {
    id: 'answerFormat',
    section: 'ai',
    label: 'Format',
    description: 'Bullet points to glance at, or a script to read out.',
    keywords: 'bullets script',
    render: (c) => <FormatControl settings={c.s} save={c.save} />
  },
  {
    id: 'answerDepth',
    section: 'ai',
    label: 'Depth',
    description: 'How much detail answers go into.',
    keywords: 'length concise standard expert short long',
    render: (c) => <DepthControl settings={c.s} save={c.save} />
  },
  {
    id: 'answerTone',
    section: 'ai',
    label: 'Tone',
    description: 'How answers sound when you say them.',
    keywords: 'professional friendly confident casual voice',
    render: (c) => <ToneControl settings={c.s} save={c.save} />
  },
  {
    id: 'autoAnswer',
    section: 'ai',
    label: 'Auto Answer',
    description:
      'Answer every detected question without pressing anything (max one per 3 s). Off: questions show as an “Answer this” chip; Ctrl+Enter answers.',
    keywords: 'automatic',
    render: ({ s, save }) => (
      <Toggle checked={s.autoAnswer} onChange={(autoAnswer) => void save({ autoAnswer })} />
    )
  },
  {
    id: 'costWarnUsd',
    section: 'ai',
    label: 'Cost warning',
    description:
      'Warn once when a session’s AI cost passes this amount (an estimate from token counts); 0 turns it off.',
    keywords: 'cost budget money spend price usd dollars guard',
    render: ({ s, save }) => (
      <UsdField
        key={s.costWarnUsd}
        value={s.costWarnUsd}
        onChange={(costWarnUsd) => void save({ costWarnUsd })}
      />
    )
  },
  {
    id: 'maxAnswerTokens',
    section: 'ai',
    label: 'Max length',
    description: 'A hard cap on answer length. Automatic follows the depth.',
    keywords: 'tokens limit words cap',
    render: ({ s, save }) => (
      <Select
        label="Max length"
        className="w-56"
        value={String(s.maxAnswerTokens)}
        options={
          MAX_LENGTH_OPTIONS.some((o) => o.value === String(s.maxAnswerTokens))
            ? MAX_LENGTH_OPTIONS
            : [
                ...MAX_LENGTH_OPTIONS,
                { value: String(s.maxAnswerTokens), label: `${s.maxAnswerTokens} tokens` }
              ]
        }
        onChange={(v) => void save({ maxAnswerTokens: Number(v) })}
      />
    )
  },
  {
    id: 'coding',
    section: 'ai',
    label: 'Coding mode',
    description:
      'Coding and system design questions (and screenshots) always get approach, code and complexity in this language. On: chat messages about code get it too.',
    keywords: 'code programming python java language system design',
    render: ({ s, save }) => (
      <span className="inline-flex items-center gap-3">
        <Select
          label="Coding language"
          value={s.codingLanguage}
          options={CODING_LANGUAGES.map((l) => ({ value: l, label: CODING_LANGUAGE_LABELS[l] }))}
          onChange={(codingLanguage) => void save({ codingLanguage })}
        />
        <Toggle checked={s.codingMode} onChange={(codingMode) => void save({ codingMode })} />
      </span>
    )
  },
  {
    id: 'clipboardHelper',
    section: 'ai',
    label: 'Clipboard helper',
    description:
      'Copy a word or short phrase (Ctrl+C) and an “Explain?” chip shows in the overlay for 4 s. The clipboard is only read while this is on, and nothing is sent unless you click.',
    keywords: 'copy explain word helper jargon terms',
    render: ({ s, save }) => (
      <Toggle
        checked={s.clipboardHelper}
        onChange={(clipboardHelper) => void save({ clipboardHelper })}
      />
    )
  },
  {
    id: 'speakingCoach',
    section: 'ai',
    label: 'Speaking coach',
    description:
      'A thin strip under the answer: your share of the talking, pace, fillers per minute and long pauses after questions, with an occasional gentle nudge (“Slow down”).',
    keywords: 'talk time pace wpm filler um uh pause coach nudge',
    render: ({ s, save }) => (
      <Toggle
        checked={s.speakingCoach}
        onChange={(speakingCoach) => void save({ speakingCoach })}
      />
    )
  },
  {
    id: 'sample',
    section: 'ai',
    label: 'Sample answer',
    description: 'A preview in your format, depth and tone; it changes as you do.',
    keywords: 'preview example',
    layout: 'block',
    render: ({ s }) => <SampleAnswer settings={s} />
  },
  // Speed
  {
    id: 'warmUpOnStart',
    section: 'speed',
    label: 'Warm up on session start',
    description: 'Opens the AI connection when a session starts, so the first answer is faster.',
    keywords: 'latency connection preconnect',
    render: ({ s, save }) => (
      <Toggle
        checked={s.warmUpOnStart}
        onChange={(warmUpOnStart) => void save({ warmUpOnStart })}
      />
    )
  },
  {
    id: 'speculativeDrafts',
    section: 'speed',
    label: 'Speculative drafts',
    description: 'Start a fast draft while they are still talking. Coming soon; saved for then.',
    keywords: 'draft early latency',
    render: ({ s, save }) => (
      <span className="inline-flex items-center gap-3">
        <span className="rounded-pill bg-keycap px-2 py-0.5 text-caption text-keycap-fg">
          Coming
        </span>
        <Toggle
          checked={s.speculativeDrafts}
          onChange={(speculativeDrafts) => void save({ speculativeDrafts })}
        />
      </span>
    )
  },
  {
    id: 'answerBankThreshold',
    section: 'speed',
    label: 'Answer bank match',
    description: 'How closely a question must match a prepared answer to use it. Coming soon.',
    keywords: 'prepared answers threshold similarity prep',
    render: ({ s, save }) => (
      <Slider
        label="Answer bank match"
        min={0.5}
        max={1}
        step={0.01}
        value={s.answerBankThreshold}
        format={percent}
        onChange={(answerBankThreshold) => void save({ answerBankThreshold })}
      />
    )
  },
  {
    id: 'diagnostics',
    section: 'speed',
    label: 'Diagnostics',
    description: 'Time to the first word of each answer since CallPilot started (p50 / p95).',
    keywords: 'latency chart p50 p95 performance',
    layout: 'block',
    render: () => <LatencyDiagnostics />
  },
  // Providers & Keys
  {
    id: 'keys',
    section: 'keys',
    label: 'API keys',
    description: 'Encrypted on this computer and never shown again. Test pings the provider.',
    keywords:
      'anthropic openai gemini google groq cerebras perplexity deepgram assemblyai speechmatics mongodb key test health latency ping masked green amber red',
    layout: 'block',
    render: () => (
      <Embedded>
        <ApiKeysSection />
      </Embedded>
    )
  },
  // Profiles & Voice
  {
    id: 'voiceProfile',
    section: 'voice',
    label: 'Voice profile',
    description:
      'Learned from 👍 / 👎, Shorter / Expand and answers you edit in the Report; updated every 10 ratings, used from the next session.',
    keywords: 'ratings feedback style learned preferences tone length',
    layout: 'block',
    render: () => <VoiceProfileSummary />
  },
  {
    id: 'preferredPhrases',
    section: 'voice',
    label: 'Preferred phrases',
    description: 'Phrases you like to say; answers use them where they fit.',
    keywords: 'words vocabulary style',
    layout: 'block',
    render: ({ s, save }) => (
      <PhraseList
        value={s.preferredPhrases}
        onChange={(preferredPhrases) => void save({ preferredPhrases })}
        placeholder="Add a phrase, then Enter (e.g. “in my experience”)"
      />
    )
  },
  {
    id: 'bannedPhrases',
    section: 'voice',
    label: 'Banned phrases',
    description: 'Words answers must never use.',
    keywords: 'avoid never words',
    layout: 'block',
    render: ({ s, save }) => (
      <PhraseList
        value={s.bannedPhrases}
        onChange={(bannedPhrases) => void save({ bannedPhrases })}
        placeholder="Add a phrase, then Enter (e.g. “synergy”)"
      />
    )
  },
  {
    id: 'documents',
    section: 'voice',
    label: 'Profile and documents',
    description: 'Your profile and documents answers can draw on in every session.',
    keywords: 'resume cv documents knowledge profile embeddings',
    layout: 'block',
    render: ({ s, save }) => (
      <Embedded>
        <KnowledgeSection settings={s} update={save} />
      </Embedded>
    )
  },
  {
    id: 'storyBank',
    section: 'voice',
    label: 'Story bank',
    description: 'Your STAR stories, reused in answers. Coming with the prep pack.',
    keywords: 'stories star examples',
    render: () => <PillButton label="Open story bank" disabled />
  },
  // Playbooks
  {
    id: 'playbookList',
    section: 'playbooks',
    label: 'Playbooks',
    description: 'Saved sets of session type, instructions, quick actions and answer style.',
    keywords: 'playbook preset interview sales support export import json template',
    layout: 'block',
    render: ({ s, save }) => (
      <Embedded>
        <PlaybooksSection settings={s} update={save} />
      </Embedded>
    )
  },
  {
    id: 'playbooks',
    section: 'playbooks',
    label: 'Quick actions',
    description: 'Buttons under the answer panel: turn built-ins on or off, or add your own.',
    keywords: 'playbook custom prompt action button shorter follow up',
    layout: 'block',
    render: ({ s, save, info }) => (
      <Embedded>
        <QuickActionsSection settings={s} update={save} platform={info?.platform ?? 'win32'} />
      </Embedded>
    )
  },
  // Privacy
  {
    id: 'saveTranscripts',
    section: 'privacy',
    label: 'Save transcripts',
    description: 'Off: only answers and notes are kept, not what was said.',
    keywords: 'history record',
    render: ({ s, save }) => (
      <Toggle
        checked={s.saveTranscripts}
        onChange={(saveTranscripts) => void save({ saveTranscripts })}
      />
    )
  },
  {
    id: 'autoDeleteDays',
    section: 'privacy',
    label: 'Auto-delete after',
    description: 'Delete sessions older than this; 0 keeps them. Checked twice a day.',
    keywords: 'retention days delete old',
    render: ({ s, save }) => (
      <DaysField
        key={s.autoDeleteDays}
        value={s.autoDeleteDays}
        onChange={(autoDeleteDays) => void save({ autoDeleteDays })}
      />
    )
  },
  {
    id: 'saveScreenshots',
    section: 'privacy',
    label: 'Save screenshots',
    description: 'Also keep screenshots on disk. Off: they stay in memory only.',
    keywords: 'images disk',
    render: ({ s, save }) => (
      <Toggle
        checked={s.saveScreenshots}
        onChange={(saveScreenshots) => void save({ saveScreenshots })}
      />
    )
  },
  {
    id: 'history',
    section: 'privacy',
    label: 'Saved sessions',
    description: 'Search, open or delete past sessions.',
    keywords: 'history past sessions search',
    layout: 'block',
    render: ({ s, save }) => (
      <Embedded>
        <SessionHistory settings={s} update={save} showPrivacy={false} />
      </Embedded>
    )
  },
  {
    id: 'deleteAll',
    section: 'privacy',
    label: 'Delete all data',
    description: 'Sessions, transcripts, resumes, documents, screenshots. Settings and keys stay.',
    keywords: 'erase wipe remove everything',
    render: () => <DeleteAllData />
  },
  // Stealth
  {
    id: 'stealth',
    section: 'stealth',
    label: 'Stealth mode',
    description: 'Hide the overlay from screen sharing and recordings, and lock it on in sessions.',
    keywords: 'invisible hidden screen share capture exclusion lock',
    layout: 'block',
    render: ({ s, save }) => (
      <Embedded>
        <div className="-mt-3">
          <StealthSettings settings={s} update={save} Toggle={LegacyToggle} />
        </div>
      </Embedded>
    )
  },
  {
    id: 'stealthTest',
    section: 'stealth',
    label: 'Self-test',
    description: 'Captures the screen the way a share does, to check the overlay is invisible.',
    keywords: 'test check capture pass fail',
    layout: 'block',
    render: () => (
      <Embedded>
        <StealthTestPage />
      </Embedded>
    )
  },
  // Advanced
  {
    id: 'logs',
    section: 'advanced',
    label: 'Logs',
    description: 'Open the folder with CallPilot’s log files (useful for bug reports).',
    keywords: 'debug log files folder',
    render: () => (
      <PillButton label="Open logs folder" onClick={() => void bridge().invoke('app:openLogs')} />
    )
  },
  {
    id: 'export',
    section: 'advanced',
    label: 'Export settings',
    description: 'Save your settings (no API keys) as a JSON file in Downloads.',
    keywords: 'backup json download',
    render: () => <ExportSettings />
  },
  {
    id: 'reset',
    section: 'advanced',
    label: 'Reset settings',
    description: 'Back to the defaults. API keys, shortcuts and your data are kept.',
    keywords: 'defaults restore',
    render: () => (
      <InlineConfirm
        label="Reset settings"
        confirmLabel="Reset now"
        onConfirm={() =>
          void bridge()
            .invoke('settings:reset')
            .then(() => notifySaved('Settings reset'))
        }
      />
    )
  },
  // About
  {
    id: 'about',
    section: 'about',
    label: 'CallPilot',
    description: 'Your private, real-time copilot for interviews, sales calls and meetings.',
    keywords: 'version platform build',
    layout: 'block',
    render: ({ info, version }) => (
      <div className="flex flex-col gap-3">
        <dl className="grid w-max grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-label">
          <dt className="text-muted">Version</dt>
          <dd className="text-fg tabular-nums">{version ?? '-'}</dd>
          <dt className="text-muted">Platform</dt>
          <dd className="text-fg">{info?.platform ?? '-'}</dd>
          <dt className="text-muted">Build</dt>
          <dd className="text-fg">{info ? (info.packaged ? 'Installed' : 'From source') : '-'}</dd>
        </dl>
        {import.meta.env.DEV && (
          <span>
            <PillButton
              label="Component gallery (dev)"
              onClick={() => void bridge().invoke('window:openGallery')}
            />
          </span>
        )}
      </div>
    )
  }
]

function DeleteAllData() {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <InlineConfirm
        label="Delete all data"
        confirmLabel="Delete everything"
        word="DELETE"
        busy={busy}
        onConfirm={() => {
          setBusy(true)
          setResult(null)
          void bridge()
            .invoke('privacy:deleteAll', { confirm: 'DELETE' })
            .then(({ deleted }) => {
              setResult(`Deleted ${deleted.toLocaleString()} records.`)
              notifySaved('Data deleted')
            })
            .catch((e: unknown) => setResult(errorText(e)))
            .finally(() => setBusy(false))
        }}
      />
      {result && <span className="text-caption text-muted">{result}</span>}
    </span>
  )
}

function ExportSettings() {
  const [path, setPath] = useState<string | null>(null)
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <PillButton
        label="Export"
        onClick={() =>
          void bridge()
            .invoke('settings:export')
            .then((p) => {
              setPath(p)
              notifySaved('Exported')
            })
            .catch((e: unknown) => setPath(errorText(e)))
        }
      />
      {path && (
        <span className="max-w-72 truncate text-caption text-muted" title={path}>
          {path}
        </span>
      )}
    </span>
  )
}

const SEARCH_TEXT = new Map(
  ROWS.map((r) => [
    r.id,
    `${r.label} ${r.description} ${r.keywords ?? ''} ${SECTIONS.find((s) => s.id === r.section)!.label}`
  ])
)

export function SettingsApp() {
  useSettingsAppearance()
  const [section, setSection] = useState<SectionId>('general')
  const [query, setQuery] = useState('')
  const info = useAppInfoStore((s) => s.info)
  const version = useAppInfoStore((s) => s.version)
  const loadInfo = useAppInfoStore((s) => s.load)

  const settings = useSettingsStore((s) => s.settings)
  const error = useSettingsStore((s) => s.error)
  const loadSettings = useSettingsStore((s) => s.load)
  const update = useSettingsStore((s) => s.update)
  const subscribeSettings = useSettingsStore((s) => s.subscribe)
  const searchRef = useRef<HTMLInputElement>(null)
  const mainRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void loadInfo()
    void loadSettings()
    return subscribeSettings()
  }, [loadInfo, loadSettings, subscribeSettings])

  // Ctrl+F focuses the search; Esc clears it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // "Saved" for every settings / shortcut change made from this window.
  const onSaved = useCallback((show: (text?: string) => void) => {
    const fire = () => {
      if (document.hasFocus()) show()
    }
    const offs = [bridge().on('settings:changed', fire), bridge().on('shortcuts:changed', fire)]
    return () => offs.forEach((off) => off())
  }, [])

  const words = useMemo(() => searchWords(query), [query])
  const visible = useMemo(
    () => (words.length ? ROWS.filter((r) => matches(SEARCH_TEXT.get(r.id)!, words)) : null),
    [words]
  )
  const counts = useMemo(() => {
    const c = new Map<SectionId, number>()
    for (const r of visible ?? []) c.set(r.section, (c.get(r.section) ?? 0) + 1)
    return c
  }, [visible])

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [section, query])

  const ctx: Ctx | null = settings ? { s: settings, save: update, info, version } : null
  const shown = visible ?? ROWS.filter((r) => r.section === section)
  const groups = SECTIONS.filter((sec) => shown.some((r) => r.section === sec.id))

  return (
    <div className="flex h-full bg-bg text-fg">
      <aside className="flex w-60 shrink-0 flex-col gap-3 border-r border-glass-border bg-surface/60 px-3 pt-4 pb-3">
        <div className="relative">
          <svg
            aria-hidden
            viewBox="0 0 16 16"
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-subtle"
          >
            <path
              d="M7 12A5 5 0 107 2a5 5 0 000 10zM14 14l-3.5-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
            placeholder="Search settings"
            aria-label="Search settings"
            className="cp-focus h-8 w-full rounded-control border border-glass-border bg-glass-strong pr-2 pl-8 text-label text-fg placeholder:text-subtle"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <SidebarNav
            label="Settings sections"
            className="w-full"
            items={SECTIONS.map((sec) => ({
              id: sec.id,
              label: sec.label,
              icon: <SectionIcon name={sec.id} />,
              ...(visible
                ? counts.get(sec.id)
                  ? { badge: counts.get(sec.id) }
                  : { disabled: true }
                : {})
            }))}
            value={visible ? (groups[0]?.id ?? section) : section}
            onChange={(id) => {
              if (visible) {
                document
                  .getElementById(`group-${id}`)
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              } else setSection(id)
            }}
          />
        </div>
      </aside>

      <main ref={mainRef} className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[680px] px-8 pt-6 pb-16">
          {!visible && (
            <h1 className="mb-1 text-heading font-semibold">
              {SECTIONS.find((s) => s.id === section)!.label}
            </h1>
          )}
          {visible && (
            <p className="mb-2 text-label text-muted">
              {visible.length === 0
                ? `No settings match “${query}”.`
                : `${visible.length} setting${visible.length === 1 ? '' : 's'} match “${query}”`}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="mb-2 rounded-control bg-danger/10 px-3 py-2 text-label text-danger"
            >
              {error}
            </p>
          )}
          {!ctx ? (
            <p className="py-8 text-label text-muted">Loading…</p>
          ) : (
            groups.map((sec) => (
              <section
                key={sec.id}
                id={`group-${sec.id}`}
                aria-label={sec.label}
                className="scroll-mt-4"
              >
                {visible && (
                  <h2 className="mt-5 mb-1 flex items-center gap-2 text-label font-semibold tracking-wide text-muted uppercase">
                    <SectionIcon name={sec.id} />
                    <Highlight text={sec.label} words={words} />
                  </h2>
                )}
                <div
                  className={cx(
                    'divide-y divide-glass-border',
                    visible && 'rounded-card border border-glass-border px-4'
                  )}
                >
                  {shown
                    .filter((r) => r.section === sec.id)
                    .map((r) => (
                      <SettingRow
                        key={r.id}
                        id={r.id}
                        label={r.label}
                        description={r.description}
                        words={words}
                        layout={r.layout ?? 'inline'}
                        {...(r.keywords ? { keywords: r.keywords } : {})}
                      >
                        {r.render(ctx)}
                      </SettingRow>
                    ))}
                </div>
              </section>
            ))
          )}
        </div>
      </main>

      <SavedToast on={onSaved} />
    </div>
  )
}
