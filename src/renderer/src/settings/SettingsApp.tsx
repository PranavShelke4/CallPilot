import { useEffect, useState } from 'react'
import { bridge } from '../lib/bridge'
import { useAppInfoStore } from '../stores/appInfo'
import { useSettingsStore } from '../stores/settings'
import { AnswersSection } from './AnswersSection'
import { AccountTab } from './AccountTab'
import { ApiKeysSection } from './ApiKeysSection'
import { KnowledgeSection } from './KnowledgeSection'
import { NewSessionForm } from './NewSessionForm'
import { SessionHistory } from './SessionHistory'
import { QuickActionsSection } from './QuickActionsSection'
import { ScreenshotsSection } from './ScreenshotsSection'
import { AudioSection } from './AudioSection'
import { ShortcutsSection } from './ShortcutsSection'
import { StealthTestPage } from './StealthTestPage'
import { TranscriptionSection } from './TranscriptionSection'

type Tab = 'general' | 'sessions' | 'account' | 'keys' | 'stealth'

const TABS: { id: Tab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'account', label: 'Account' },
  { id: 'keys', label: 'API keys' },
  { id: 'stealth', label: 'Stealth test' }
]

function Toggle({
  id,
  checked,
  disabled,
  onChange
}: {
  id: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
        checked ? 'bg-emerald-500' : 'bg-neutral-300'
      }`}
    >
      <span
        className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-5' : ''
        }`}
      />
    </button>
  )
}

export function SettingsApp() {
  const [tab, setTab] = useState<Tab>('general')
  const info = useAppInfoStore((s) => s.info)
  const version = useAppInfoStore((s) => s.version)
  const loadInfo = useAppInfoStore((s) => s.load)

  const settings = useSettingsStore((s) => s.settings)
  const error = useSettingsStore((s) => s.error)
  const loadSettings = useSettingsStore((s) => s.load)
  const updateSettings = useSettingsStore((s) => s.update)
  const subscribeSettings = useSettingsStore((s) => s.subscribe)

  useEffect(() => {
    void loadInfo()
    void loadSettings()
    return subscribeSettings()
  }, [loadInfo, loadSettings, subscribeSettings])

  return (
    <div className="flex h-full flex-col bg-neutral-50 text-neutral-900">
      <header className="border-b border-neutral-200 px-8 pt-5">
        <h1 className="text-xl font-semibold">Settings</h1>
        <nav className="mt-3 flex gap-1" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${
                tab === t.id
                  ? 'border-neutral-900 font-medium text-neutral-900'
                  : 'border-transparent text-neutral-500 hover:text-neutral-800'
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="flex-1 space-y-4 overflow-y-auto px-8 py-6">
        {tab === 'stealth' ? (
          <StealthTestPage />
        ) : tab === 'account' ? (
          <AccountTab settings={settings} update={updateSettings} />
        ) : tab === 'sessions' ? (
          <>
            <NewSessionForm settings={settings} />
            <KnowledgeSection settings={settings} update={updateSettings} />
            <SessionHistory settings={settings} update={updateSettings} />
          </>
        ) : tab === 'keys' ? (
          <ApiKeysSection />
        ) : (
          <>
            <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-neutral-700">Privacy</h2>
              <div className="mt-3 flex items-start justify-between gap-6">
                <label htmlFor="stealth-mode" className="text-sm">
                  <span className="font-medium">Stealth mode</span>
                  <span className="mt-0.5 block text-neutral-500">
                    Hide the overlay from screen sharing, recordings and screenshots. You still see
                    it on your own screen.
                  </span>
                </label>
                <Toggle
                  id="stealth-mode"
                  checked={settings?.stealthMode ?? false}
                  disabled={!settings}
                  onChange={(stealthMode) => void updateSettings({ stealthMode })}
                />
              </div>
              {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
            </section>

            <AudioSection settings={settings} update={updateSettings} Toggle={Toggle} />

            <TranscriptionSection settings={settings} update={updateSettings} />

            <AnswersSection settings={settings} update={updateSettings} />

            <ScreenshotsSection settings={settings} update={updateSettings} />

            <QuickActionsSection
              settings={settings}
              update={updateSettings}
              platform={info?.platform ?? 'win32'}
            />

            <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-neutral-700">Startup</h2>
              <div className="mt-3 flex items-start justify-between gap-6">
                <label htmlFor="launch-at-startup" className="text-sm">
                  <span className="font-medium">Launch at startup</span>
                  <span className="mt-0.5 block text-neutral-500">
                    Start CallPilot in the system tray when you sign in to Windows. The overlay
                    stays hidden until you open it.
                    {info && !info.packaged && (
                      <span className="mt-1 block text-amber-700">
                        Running from source: the setting is saved but only takes effect in the
                        installed app.
                      </span>
                    )}
                  </span>
                </label>
                <Toggle
                  id="launch-at-startup"
                  checked={settings?.launchAtStartup ?? false}
                  disabled={!settings}
                  onChange={(launchAtStartup) => void updateSettings({ launchAtStartup })}
                />
              </div>
            </section>

            <ShortcutsSection platform={info?.platform ?? 'win32'} />

            <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-neutral-700">About</h2>
              <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
                <dt className="text-neutral-500">App</dt>
                <dd>{info?.name ?? '-'}</dd>
                <dt className="text-neutral-500">Version</dt>
                <dd>{version ?? '-'}</dd>
                <dt className="text-neutral-500">Platform</dt>
                <dd>{info?.platform ?? '-'}</dd>
              </dl>
              {import.meta.env.DEV && (
                <button
                  type="button"
                  onClick={() => void bridge().invoke('window:openGallery')}
                  className="mt-4 rounded-md border border-neutral-300 px-3 py-1 text-sm hover:bg-neutral-50"
                >
                  Component gallery (dev)
                </button>
              )}
            </section>
          </>
        )}
      </main>

      <footer className="flex justify-end border-t border-neutral-200 px-8 py-4">
        <button
          type="button"
          onClick={() => void bridge().invoke('window:closeSelf')}
          className="rounded-lg bg-neutral-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-neutral-700"
        >
          Close
        </button>
      </footer>
    </div>
  )
}
