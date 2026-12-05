/**
 * Home: the app's main window. Sidebar (Sessions, Resumes, Prep packs, Practice, Settings) and
 * the sessions list: All / Interview / Regular / Mock tabs, search, "Active / Ready to start"
 * and "Past sessions".
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { groupSessions, type HomeSession, type SessionTab } from '@shared/home'
import type { ThemeSetting } from '@shared/tokens'
import { PillButton, Segmented, SidebarNav, Spinner, useAppearance } from '@ui'
import { bridge } from '../lib/bridge'
import { SessionRow } from './SessionRow'
import { ResumesPage } from '../resumes/ResumesPage'
import { PracticePage } from '../practice/PracticePage'

type Section = 'sessions' | 'resumes' | 'prep' | 'practice' | 'settings'

const Icon = ({ d }: { d: string }) => (
  <svg
    viewBox="0 0 24 24"
    width={16}
    height={16}
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d={d} />
  </svg>
)

const NAV = [
  { id: 'sessions', label: 'Sessions', icon: <Icon d="M4 6h16M4 12h16M4 18h10" /> },
  { id: 'resumes', label: 'Resumes', icon: <Icon d="M7 3h7l5 5v13H7zM14 3v5h5" /> },
  {
    id: 'prep',
    label: 'Prep packs',
    icon: <Icon d="M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4" />
  },
  {
    id: 'practice',
    label: 'Practice',
    icon: (
      <Icon d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3" />
    )
  },
  {
    id: 'settings',
    label: 'Settings',
    icon: <Icon d="M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM4 12h2M18 12h2M12 4v2M12 18v2" />
  }
] as const

function useTheme(): ThemeSetting | undefined {
  const [theme, setTheme] = useState<ThemeSetting>()
  useEffect(() => {
    void bridge()
      .invoke('settings:get')
      .then((s) => setTheme(s.theme))
      .catch(() => setTheme('dark'))
    return bridge().on('settings:changed', (s) => setTheme(s.theme))
  }, [])
  return theme
}

function useSessions(): { sessions: HomeSession[] | null | undefined; reload: () => void } {
  const [sessions, setSessions] = useState<HomeSession[] | null | undefined>(undefined)
  const reload = useCallback(() => {
    void bridge()
      .invoke('home:sessions')
      .then(setSessions)
      .catch(() => setSessions(null))
  }, [])
  useEffect(() => {
    reload()
    const off = bridge().on('home:changed', reload)
    window.addEventListener('focus', reload)
    const timer = setInterval(reload, 30_000)
    return () => {
      off()
      window.removeEventListener('focus', reload)
      clearInterval(timer)
    }
  }, [reload])
  return { sessions, reload }
}

function SectionTitle({ children, count }: { children: ReactNode; count: number }) {
  return (
    <h2 className="mb-2 flex items-center gap-2 text-label font-semibold tracking-wide text-muted uppercase">
      {children}
      <span className="rounded-pill bg-hover px-1.5 text-caption">{count}</span>
    </h2>
  )
}

function Empty({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="grid flex-1 place-items-center">
      <div className="max-w-sm text-center">
        <p className="text-title font-semibold text-fg">{title}</p>
        <p className="mt-1 text-body text-muted">{body}</p>
        {action && <div className="mt-4 flex justify-center">{action}</div>}
      </div>
    </div>
  )
}

function SessionsView() {
  const { sessions } = useSessions()
  const [tab, setTab] = useState<SessionTab>('all')
  const [query, setQuery] = useState('')
  const grouped = useMemo(() => groupSessions(sessions ?? [], tab, query), [sessions, tab, query])

  const newSession = () => void bridge().invoke('window:openWizard', {})

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 px-8 py-6">
      <header className="flex items-center gap-4">
        <h1 className="text-heading font-semibold text-fg">Sessions</h1>
        <span className="flex-1" />
        <PillButton variant="accent" label="New session" onClick={newSession} />
      </header>
      <div className="flex items-center gap-3">
        <Segmented
          label="Session type"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'all', label: 'All' },
            { value: 'interview', label: 'Interview' },
            { value: 'regular', label: 'Regular' },
            { value: 'mock', label: 'Mock' }
          ]}
        />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search company, role or round"
          aria-label="Search sessions"
          className="cp-focus h-9 w-80 rounded-pill border border-glass-border bg-glass-strong px-4 text-label text-fg placeholder:text-subtle"
        />
      </div>

      {sessions === undefined ? (
        <div className="grid flex-1 place-items-center">
          <Spinner size={24} />
        </div>
      ) : sessions === null ? (
        <Empty
          title="Connect a database to plan sessions"
          body="Sessions are saved in MongoDB. Add your connection string in Settings > API keys."
          action={
            <PillButton
              label="Open Settings"
              onClick={() => void bridge().invoke('window:openSettings')}
            />
          }
        />
      ) : sessions.length === 0 ? (
        <Empty
          title="No sessions yet"
          body="Plan an interview or a call, and CallPilot gets it ready to start."
          action={<PillButton variant="accent" label="New session" onClick={newSession} />}
        />
      ) : (
        <div className="overlay-scroll -mr-2 min-h-0 flex-1 space-y-6 overflow-y-auto pr-2">
          <section>
            <SectionTitle count={grouped.active.length}>Active / Ready to start</SectionTitle>
            {grouped.active.length ? (
              <ul className="space-y-2">
                {grouped.active.map((s) => (
                  <SessionRow key={s.id} session={s} />
                ))}
              </ul>
            ) : (
              <p className="text-label text-subtle">
                Nothing planned{query || tab !== 'all' ? ' here' : ''}.
              </p>
            )}
          </section>
          <section>
            <SectionTitle count={grouped.past.length}>Past sessions</SectionTitle>
            {grouped.past.length ? (
              <ul className="space-y-2">
                {grouped.past.map((s) => (
                  <SessionRow key={s.id} session={s} />
                ))}
              </ul>
            ) : (
              <p className="text-label text-subtle">
                No past sessions{query || tab !== 'all' ? ' here' : ''}.
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  )
}

const COMING: Record<'prep', { title: string; body: string }> = {
  prep: {
    title: 'Prep packs',
    body: 'Briefs, likely questions and drafted answers for each session. Coming next.'
  }
}

export function HomeApp() {
  useAppearance(useTheme(), 14)
  const [section, setSection] = useState<Section>('sessions')

  return (
    <div className="flex h-screen bg-canvas font-ui text-fg [background-image:radial-gradient(ellipse_at_top_left,rgb(91_140_255/0.10),transparent_55%),radial-gradient(ellipse_at_bottom_right,rgb(214_87_143/0.08),transparent_50%)]">
      <aside className="flex w-60 shrink-0 flex-col gap-6 border-r border-glass-border bg-glass px-3 py-5 backdrop-blur-glass">
        <div className="px-3 text-title font-semibold">CallPilot</div>
        <SidebarNav
          label="CallPilot"
          className="w-full"
          value={section}
          onChange={(id) => {
            if (id === 'settings') void bridge().invoke('window:openSettings')
            else setSection(id)
          }}
          items={NAV}
        />
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        {section === 'sessions' ? (
          <SessionsView />
        ) : section === 'resumes' ? (
          <ResumesPage />
        ) : section === 'practice' ? (
          <PracticePage />
        ) : section === 'settings' ? null : (
          <div className="flex flex-1 flex-col px-8 py-6">
            <h1 className="text-heading font-semibold">{COMING[section].title}</h1>
            <Empty title={COMING[section].title} body={COMING[section].body} />
          </div>
        )}
      </main>
    </div>
  )
}
