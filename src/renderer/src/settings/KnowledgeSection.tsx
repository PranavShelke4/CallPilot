import { useEffect, useState } from 'react'
import type { DocumentInput, KnowledgeInfo } from '@shared/knowledge'
import {
  EMBEDDING_CONFIG,
  EMBEDDING_PROVIDERS,
  effectiveEmbeddingModel,
  type EmbeddingProviderId
} from '@shared/llmModels'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { bridge } from '../lib/bridge'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

const ACCEPT = '.pdf,.docx,.txt,.md,.markdown'
const button =
  'rounded-md border border-neutral-300 px-2.5 py-1 text-xs font-medium hover:bg-neutral-100 disabled:opacity-50'

async function fromFile(file: File): Promise<DocumentInput> {
  return { name: file.name, data: new Uint8Array(await file.arrayBuffer()) }
}

/** File picker + "Paste text" for one kind of document. */
function DocumentPicker({
  label,
  busy,
  onPick
}: {
  label: string
  busy: boolean
  onPick: (input: DocumentInput) => void
}) {
  const [pasting, setPasting] = useState(false)
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  return (
    <div className="mt-2">
      <div className="flex items-center gap-2">
        <label
          className={`${button} cursor-pointer ${busy ? 'pointer-events-none opacity-50' : ''}`}
        >
          {label}
          <input
            type="file"
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void fromFile(file).then(onPick)
            }}
          />
        </label>
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={() => setPasting(!pasting)}
        >
          Paste text
        </button>
      </div>
      {pasting && (
        <div className="mt-2 flex flex-col gap-1.5">
          <input
            className="rounded-md border border-neutral-300 px-2 py-1 text-sm"
            placeholder="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <textarea
            className="rounded-md border border-neutral-300 px-2 py-1 text-xs"
            rows={5}
            placeholder="Paste the text here"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="flex justify-end">
            <button
              type="button"
              className={button}
              disabled={busy || !text.trim()}
              onClick={() => {
                onPick({ name: name.trim() || 'Pasted text', text })
                setText('')
                setName('')
                setPasting(false)
              }}
            >
              Add
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Settings > Sessions: the profile and documents answers can draw on. */
export function KnowledgeSection({
  settings,
  update
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
}) {
  const [info, setInfo] = useState<KnowledgeInfo | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void bridge()
      .invoke('docs:list')
      .then(setInfo)
      .catch(() => {})
    return bridge().on('docs:changed', setInfo)
  }, [])

  const run = async (what: string, call: () => Promise<KnowledgeInfo>) => {
    setBusy(what)
    setError(null)
    try {
      setInfo(await call())
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(null)
    }
  }

  const provider: EmbeddingProviderId = settings?.embeddingProvider ?? 'openai'
  const model = effectiveEmbeddingModel(provider, settings?.embeddingModel ?? '')
  const globalDocs = info?.documents.filter((d) => d.scope === 'global') ?? []
  const sessionDocs = info?.documents.filter((d) => d.scope === 'session') ?? []

  return (
    <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-neutral-700">Documents and profile</h2>
      <p className="mt-1 text-xs text-neutral-500">
        Your profile is in every answer. Documents are searched on each question: the 4 most
        relevant passages are added.
      </p>
      {info?.problem && <p className="mt-2 text-xs text-amber-700">{info.problem}</p>}

      <h3 className="mt-4 text-sm font-medium">My profile / resume</h3>
      {info?.profile ? (
        <div className="mt-1 rounded-md bg-neutral-50 p-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">{info.profile.name}</span>
            <span className="text-neutral-500">
              ~{info.profile.tokens} tokens{info.profile.summarized ? ' (summarised)' : ''}
            </span>
          </div>
          <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-neutral-600">
            {info.profile.preview}
          </p>
          <button
            type="button"
            className="mt-1 text-neutral-400 hover:text-red-600"
            disabled={!!busy}
            onClick={() => void run('profile', () => bridge().invoke('docs:clearProfile'))}
          >
            Remove
          </button>
        </div>
      ) : (
        <p className="mt-1 text-xs text-neutral-500">
          None yet. Long resumes are summarised to 1,500 tokens.
        </p>
      )}
      <DocumentPicker
        label={
          busy === 'profile' ? 'Saving…' : info?.profile ? 'Replace profile' : 'Upload profile'
        }
        busy={!!busy}
        onPick={(input) => void run('profile', () => bridge().invoke('docs:setProfile', input))}
      />

      <h3 className="mt-5 text-sm font-medium">Documents for every session</h3>
      <ul className="mt-1 divide-y divide-neutral-100 text-xs">
        {globalDocs.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-2 py-1.5">
            <span className="truncate">{d.name}</span>
            <span className="flex shrink-0 items-center gap-3 text-neutral-500">
              {d.chunks ? `${d.chunks} passages` : 'not indexed'}
              <button
                type="button"
                className="text-neutral-400 hover:text-red-600"
                disabled={!!busy}
                onClick={() => void run(d.id, () => bridge().invoke('docs:delete', { id: d.id }))}
              >
                Delete
              </button>
            </span>
          </li>
        ))}
        {globalDocs.length === 0 && <li className="py-1.5 text-neutral-500">None yet.</li>}
      </ul>
      <DocumentPicker
        label={busy === 'add' ? 'Indexing…' : 'Add document'}
        busy={!!busy}
        onPick={(input) => void run('add', () => bridge().invoke('docs:add', input))}
      />
      {sessionDocs.length > 0 && (
        <p className="mt-3 text-xs text-neutral-500">
          This session: {sessionDocs.map((d) => `${d.name} (${d.chunks} passages)`).join(', ')}
        </p>
      )}

      <div className="mt-5 flex items-center justify-between gap-4 text-sm">
        <span className="font-medium">Search with</span>
        <span className="flex gap-2">
          <select
            className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs"
            value={provider}
            disabled={!settings}
            onChange={(e) =>
              void update({
                embeddingProvider: e.target.value as EmbeddingProviderId,
                embeddingModel: ''
              })
            }
          >
            {EMBEDDING_PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {EMBEDDING_CONFIG[p].label}
              </option>
            ))}
          </select>
          <select
            className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs"
            value={model}
            disabled={!settings}
            onChange={(e) =>
              void update({
                embeddingModel:
                  e.target.value === EMBEDDING_CONFIG[provider].defaultModel ? '' : e.target.value
              })
            }
          >
            {EMBEDDING_CONFIG[provider].models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </span>
      </div>
      <p className="mt-1 text-right text-[11px] text-neutral-400">
        Changing the model re-indexes your documents.
      </p>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </section>
  )
}
