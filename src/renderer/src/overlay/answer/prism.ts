/**
 * Prism with extra languages. prism-react-renderer bundles JS/TS, Python, Go, Rust, C/C++,
 * SQL, JSON, YAML and a few more; interviews also need Java, C#, Bash, Ruby, PHP, Kotlin
 * (bundled) and Scala. prismjs language files register on a global `Prism`, so it is set
 * first (see prismGlobal.ts, imported before them).
 */
import './prismGlobal'
import 'prismjs/components/prism-java'
import 'prismjs/components/prism-csharp'
import 'prismjs/components/prism-bash'
import 'prismjs/components/prism-ruby'
import 'prismjs/components/prism-markup-templating'
import 'prismjs/components/prism-php'
import 'prismjs/components/prism-scala'
import { Prism } from 'prism-react-renderer'

export { Prism }

const ALIASES: Record<string, string> = {
  'c#': 'csharp',
  cs: 'csharp',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  rb: 'ruby',
  golang: 'go',
  'c++': 'cpp',
  html: 'markup',
  xml: 'markup',
  plaintext: 'text'
}

/** Prism language id for a fence label, or 'text' when unknown. */
export function prismLanguage(label: string | undefined): string {
  const lower = (label ?? '').toLowerCase()
  const id = ALIASES[lower] ?? lower
  return id && Prism.languages[id] ? id : 'text'
}
