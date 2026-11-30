/**
 * Code highlighting with Shiki, loaded lazily: the core, one theme, and each language only
 * when an answer first uses it. The JavaScript regex engine avoids WebAssembly, which the
 * Content-Security-Policy does not allow.
 */
import type { HighlighterCore, LanguageInput } from 'shiki/core'

const LANGS: Record<string, () => Promise<{ default: LanguageInput }>> = {
  python: () => import('@shikijs/langs/python'),
  javascript: () => import('@shikijs/langs/javascript'),
  typescript: () => import('@shikijs/langs/typescript'),
  tsx: () => import('@shikijs/langs/tsx'),
  jsx: () => import('@shikijs/langs/jsx'),
  java: () => import('@shikijs/langs/java'),
  cpp: () => import('@shikijs/langs/cpp'),
  c: () => import('@shikijs/langs/c'),
  csharp: () => import('@shikijs/langs/csharp'),
  go: () => import('@shikijs/langs/go'),
  rust: () => import('@shikijs/langs/rust'),
  kotlin: () => import('@shikijs/langs/kotlin'),
  swift: () => import('@shikijs/langs/swift'),
  ruby: () => import('@shikijs/langs/ruby'),
  php: () => import('@shikijs/langs/php'),
  sql: () => import('@shikijs/langs/sql'),
  bash: () => import('@shikijs/langs/bash'),
  json: () => import('@shikijs/langs/json'),
  yaml: () => import('@shikijs/langs/yaml'),
  html: () => import('@shikijs/langs/html'),
  css: () => import('@shikijs/langs/css')
}

const ALIASES: Record<string, string> = {
  py: 'python',
  js: 'javascript',
  ts: 'typescript',
  'c++': 'cpp',
  cc: 'cpp',
  cs: 'csharp',
  'c#': 'csharp',
  golang: 'go',
  rs: 'rust',
  kt: 'kotlin',
  rb: 'ruby',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  yml: 'yaml',
  postgres: 'sql',
  postgresql: 'sql',
  mysql: 'sql'
}

export const SHIKI_THEME = 'github-dark-default'

/** The Shiki language id for a fence label, or null if it isn't one we load. */
export function shikiLanguage(label: string | undefined): string | null {
  const key = (label ?? '').toLowerCase()
  const id = ALIASES[key] ?? key
  return id in LANGS ? id : null
}

let highlighter: Promise<HighlighterCore> | null = null
const loaded = new Map<string, Promise<void>>()

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, theme] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
      import('@shikijs/themes/github-dark-default')
    ])
    return createHighlighterCore({
      themes: [theme.default],
      langs: [],
      engine: createJavaScriptRegexEngine()
    })
  })()
  return highlighter
}

/** Highlighted HTML for `code` (Shiki escapes the code), or null for unknown languages. */
export async function highlight(code: string, label: string | undefined): Promise<string | null> {
  const lang = shikiLanguage(label)
  if (!lang) return null
  const h = await getHighlighter()
  let ready = loaded.get(lang)
  if (!ready) {
    ready = LANGS[lang]!().then((m) => h.loadLanguage(m.default))
    loaded.set(lang, ready)
  }
  await ready
  return h.codeToHtml(code, { lang, theme: SHIKI_THEME })
}
