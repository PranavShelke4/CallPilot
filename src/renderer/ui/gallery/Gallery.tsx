/**
 * Dev-only component gallery: every design-system component in every state, in dark and
 * light, at any overlay font size. Open it at /gallery on the dev server (`npm run dev`), or
 * from Settings > General > "Component gallery" in development.
 */
import { useState, type ReactNode } from 'react'
import { OVERLAY_FONT_SIZE, type ThemeSetting } from '@shared/tokens'
import {
  Card,
  Chip,
  DangerButton,
  GlassPanel,
  IconButton,
  KbdRecorder,
  KeyCap,
  LevelMeter,
  PillButton,
  Segmented,
  Select,
  SidebarNav,
  Spinner,
  StatusDot,
  TextArea,
  Toast,
  Toggle,
  Tooltip,
  useAppearance
} from '..'

const BACKDROPS = {
  wallpaper:
    'radial-gradient(circle at 20% 20%, #4f5fd6 0, transparent 45%), radial-gradient(circle at 80% 30%, #d6578f 0, transparent 40%), radial-gradient(circle at 50% 90%, #2fb39a 0, transparent 45%), #15161c',
  document:
    'repeating-linear-gradient(0deg, transparent 0 22px, rgba(127,127,127,0.18) 22px 23px), linear-gradient(#f7f7f5, #ecebe6)',
  plain: 'var(--cp-bg)'
} as const
type Backdrop = keyof typeof BACKDROPS

const Mic = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
    <rect x="9" y="3" width="6" height="12" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" strokeLinecap="round" />
  </svg>
)
const Gear = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="12" r="3" />
    <path
      d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"
      strokeLinecap="round"
    />
  </svg>
)
const Camera = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M4 8h3l2-3h6l2 3h3v11H4z" strokeLinejoin="round" />
    <circle cx="12" cy="13" r="3.5" />
  </svg>
)

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-label font-semibold tracking-wide text-muted uppercase">{title}</h2>
      {children}
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="w-28 shrink-0 text-caption text-muted">{label}</span>
      {children}
    </div>
  )
}

export function Gallery() {
  const [theme, setTheme] = useState<ThemeSetting>('dark')
  const [fontSize, setFontSize] = useState<number>(OVERLAY_FONT_SIZE.default)
  const [backdrop, setBackdrop] = useState<Backdrop>('wallpaper')
  useAppearance(theme, fontSize)

  const [toggle, setToggle] = useState(true)
  const [mode, setMode] = useState<'general' | 'interview' | 'sales'>('interview')
  const [model, setModel] = useState('sonnet')
  const [notes, setNotes] = useState('Mention the 40% latency drop after the caching change.')
  const [shortcut, setShortcut] = useState<string | null>('CommandOrControl+Shift+Enter')
  const [nav, setNav] = useState<'general' | 'answers' | 'audio' | 'shortcuts' | 'account'>(
    'answers'
  )
  const [words, setWords] = useState(['Kubernetes', 'Postgres', 'OKR', 'p95'])
  const [level, setLevel] = useState(0.6)

  return (
    <div className="min-h-screen font-ui text-fg" style={{ background: BACKDROPS[backdrop] }}>
      {/* Controls */}
      <header className="sticky top-0 z-10 border-b border-glass-border bg-glass-strong backdrop-blur-strong">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-6 py-3">
          <h1 className="text-title font-semibold">CallPilot components</h1>
          <span className="rounded-pill bg-keycap px-2 text-caption text-keycap-fg">dev only</span>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <Segmented
              label="Theme"
              size="sm"
              value={theme}
              onChange={setTheme}
              options={[
                { value: 'dark', label: 'Dark' },
                { value: 'light', label: 'Light' },
                { value: 'system', label: 'System' }
              ]}
            />
            <Segmented
              label="Backdrop"
              size="sm"
              value={backdrop}
              onChange={setBackdrop}
              options={[
                { value: 'wallpaper', label: 'Wallpaper' },
                { value: 'document', label: 'Document' },
                { value: 'plain', label: 'Plain' }
              ]}
            />
            <label className="flex items-center gap-2 text-label text-muted">
              Overlay font
              <input
                type="range"
                min={OVERLAY_FONT_SIZE.min}
                max={OVERLAY_FONT_SIZE.max}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="accent-[var(--cp-accent)]"
              />
              <span className="w-10 tabular-nums text-fg">{fontSize}px</span>
            </label>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl gap-10 px-6 py-8">
        {/* The overlay, assembled from the components */}
        <Section title="Overlay (composed)">
          <GlassPanel className="flex max-w-2xl flex-col gap-3">
            <div className="flex items-center gap-2">
              <StatusDot tone="listening" label="Listening" />
              <LevelMeter bars={4} label="Them" />
              <LevelMeter bars={4} level={0.35} label="Me" />
              <div className="ml-auto flex items-center gap-1">
                <IconButton icon={<Mic />} label="Mute mic" status="listening" />
                <IconButton icon={<Camera />} label="Screenshot" />
                <IconButton icon={<Gear />} label="Settings" />
                <DangerButton label="End" shortcut="Ctrl+Shift+E" />
              </div>
            </div>
            <p className="text-body leading-relaxed">
              <span className="text-muted">Them: </span>How would you design a rate limiter for
              millions of users?
            </p>
            <div className="flex flex-wrap gap-2">
              <PillButton label="Assist" shortcut="CommandOrControl+Enter" variant="accent" />
              <PillButton label="What should I say?" shortcut="Alt+1" />
              <PillButton label="Follow-ups" shortcut="Alt+2" />
              <PillButton label="Recap" shortcut="Alt+3" />
            </div>
          </GlassPanel>
        </Section>

        <div className="grid gap-10 md:grid-cols-2">
          <Section title="GlassPanel · Card">
            <GlassPanel>
              <p className="text-body">Glass panel (default)</p>
              <p className="text-label text-muted">Blur {`var(--cp-blur-glass)`}, radius 18px</p>
            </GlassPanel>
            <GlassPanel strong>
              <p className="text-body">Glass panel, strong</p>
            </GlassPanel>
            <Card
              title="Card title"
              description="Opaque surface with a title row"
              actions={<PillButton label="Action" />}
            >
              <p className="text-body text-muted">Card body text.</p>
            </Card>
          </Section>

          <Section title="KeyCap">
            <Row label="Windows">
              <KeyCap shortcut="CommandOrControl+Shift+Enter" />
              <KeyCap shortcut="Alt+S" />
              <KeyCap shortcut="Ctrl+Up" />
            </Row>
            <Row label="macOS">
              <KeyCap shortcut="CommandOrControl+Shift+Enter" platform="darwin" />
              <KeyCap shortcut="Alt+Backspace" platform="darwin" />
            </Row>
            <Row label="Text / sizes">
              <KeyCap shortcut="Ctrl ⇧ ↵" />
              <KeyCap shortcut="Ctrl+K" size="md" />
            </Row>
          </Section>

          <Section title="PillButton">
            <Row label="Glass">
              <PillButton label="Recap" />
              <PillButton label="Recap" shortcut="Alt+3" />
              <PillButton label="Screenshot" icon={<Camera />} />
            </Row>
            <Row label="Active / accent">
              <PillButton label="Auto" active />
              <PillButton label="Assist" variant="accent" shortcut="CommandOrControl+Enter" />
            </Row>
            <Row label="Loading / disabled">
              <PillButton label="Thinking" loading />
              <PillButton label="Disabled" disabled shortcut="Alt+4" />
            </Row>
          </Section>

          <Section title="DangerButton · IconButton">
            <Row label="Danger">
              <DangerButton label="End" />
              <DangerButton label="End" shortcut="Ctrl+Shift+E" />
              <DangerButton label="Delete" subtle />
              <DangerButton label="End" disabled />
            </Row>
            <Row label="Icon">
              <IconButton icon={<Mic />} label="Mic" />
              <IconButton icon={<Mic />} label="Mic live" status="listening" />
              <IconButton icon={<Mic />} label="Mic error" status="error" />
              <IconButton icon={<Gear />} label="Settings" active />
              <IconButton icon={<Gear />} label="Small" size="sm" />
              <IconButton icon={<Gear />} label="Disabled" disabled />
            </Row>
          </Section>

          <Section title="Chip">
            <Row label="Word (removable)">
              {words.map((w) => (
                <Chip key={w} onRemove={() => setWords((all) => all.filter((x) => x !== w))}>
                  {w}
                </Chip>
              ))}
              {words.length === 0 && (
                <PillButton
                  label="Reset"
                  onClick={() => setWords(['Kubernetes', 'Postgres', 'OKR', 'p95'])}
                />
              )}
            </Row>
            <Row label="Jargon">
              <Chip variant="jargon">idempotency</Chip>
              <Chip variant="jargon">token bucket</Chip>
              <Chip variant="jargon" selected onClick={() => {}}>
                selected
              </Chip>
            </Row>
            <Row label="Clickable">
              <Chip onClick={() => {}}>Tell me about yourself</Chip>
            </Row>
          </Section>

          <Section title="StatusDot · Spinner · LevelMeter">
            <Row label="Status">
              <StatusDot tone="idle" label="Idle" />
              <StatusDot tone="listening" label="Listening" />
              <StatusDot tone="thinking" label="Thinking" />
              <StatusDot tone="success" label="Saved" />
              <StatusDot tone="warning" label="Low credit" />
              <StatusDot tone="error" label="Error" />
            </Row>
            <Row label="Spinner">
              <Spinner size={14} />
              <Spinner size={20} />
              <Spinner size={28} />
            </Row>
            <Row label="Level (live)">
              <LevelMeter bars={3} level={level} />
              <LevelMeter bars={4} level={level} />
              <LevelMeter bars={5} level={level} />
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={level}
                onChange={(e) => setLevel(Number(e.target.value))}
                aria-label="Level"
              />
            </Row>
            <Row label="Idle wave / off">
              <LevelMeter bars={3} />
              <LevelMeter bars={5} />
              <LevelMeter bars={4} active={false} />
            </Row>
          </Section>

          <Section title="Toggle · Segmented · Select">
            <Toggle
              checked={toggle}
              onChange={setToggle}
              label="Auto Answer"
              description="Answer questions as soon as they're asked"
            />
            <Row label="Bare / disabled">
              <Toggle checked={toggle} onChange={setToggle} />
              <Toggle checked={false} onChange={() => {}} disabled />
              <Toggle checked onChange={() => {}} disabled />
            </Row>
            <Row label="Segmented">
              <Segmented
                label="Mode"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'general', label: 'General' },
                  { value: 'interview', label: 'Interview' },
                  { value: 'sales', label: 'Sales' }
                ]}
              />
            </Row>
            <Row label="Small / disabled">
              <Segmented
                size="sm"
                value="b"
                onChange={() => {}}
                options={[
                  { value: 'a', label: 'Short' },
                  { value: 'b', label: 'Medium' },
                  { value: 'c', label: 'Long', disabled: true }
                ]}
              />
            </Row>
            <Row label="Select">
              <Select
                label="Model"
                value={model}
                onChange={setModel}
                className="w-48"
                options={[
                  { value: 'haiku', label: 'Claude Haiku' },
                  { value: 'sonnet', label: 'Claude Sonnet' },
                  { value: 'opus', label: 'Claude Opus' }
                ]}
              />
              <Select
                label="Disabled"
                value="x"
                onChange={() => {}}
                disabled
                options={[{ value: 'x', label: 'Disabled' }]}
              />
            </Row>
          </Section>

          <Section title="TextArea · KbdRecorder">
            <TextArea
              label="Notes for the AI"
              value={notes}
              onChange={setNotes}
              maxLength={120}
              rows={3}
            />
            <TextArea
              label="Over the limit"
              value={'x'.repeat(130)}
              onChange={() => {}}
              maxLength={120}
              rows={2}
            />
            <TextArea
              label="Disabled"
              value=""
              placeholder="Disabled"
              onChange={() => {}}
              disabled
              rows={2}
            />
            <Row label="Recorder">
              <KbdRecorder value={shortcut} onChange={setShortcut} label="Assist shortcut" />
              <KbdRecorder value={null} onChange={() => {}} label="Empty" />
            </Row>
          </Section>

          <Section title="Tooltip · Toast">
            <Row label="Tooltip">
              <Tooltip content="Hover or focus to show">
                <PillButton label="Hover me" />
              </Tooltip>
              <Tooltip
                content={
                  <>
                    Screenshot <KeyCap shortcut="Ctrl+Shift+S" />
                  </>
                }
                open
                side="bottom"
              >
                <IconButton icon={<Camera />} label="Screenshot" />
              </Tooltip>
            </Row>
            <div className="mt-6 flex flex-col gap-2">
              <Toast title="Copied to clipboard" tone="success" onClose={() => {}} />
              <Toast
                title="Question detected"
                message="How would you design a rate limiter?"
                action={{ label: 'Answer', onClick: () => {} }}
              />
              <Toast
                title="5 minutes of credit left"
                message="Auto-extend is off."
                tone="warning"
                action={{ label: 'Extend', onClick: () => {} }}
                onClose={() => {}}
              />
              <Toast
                title="Deepgram rejected the API key"
                message="Check it in Settings > API keys."
                tone="danger"
              />
            </div>
          </Section>

          <Section title="SidebarNav">
            <GlassPanel className="w-fit">
              <SidebarNav
                value={nav}
                onChange={setNav}
                items={[
                  { id: 'general', label: 'General', icon: <Gear /> },
                  { id: 'answers', label: 'Answers' },
                  { id: 'audio', label: 'Audio', icon: <Mic />, badge: 2 },
                  { id: 'shortcuts', label: 'Shortcuts' },
                  { id: 'account', label: 'Account', disabled: true }
                ]}
              />
            </GlassPanel>
          </Section>
        </div>
      </main>
    </div>
  )
}
