import { Children, isValidElement, memo, useEffect, useRef, useState, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Highlight, themes } from 'prism-react-renderer'
import { bridge } from '../../lib/bridge'
import { prismLanguage } from './prism'

/** Copies `text` via main (renderers have no clipboard permission) and confirms briefly. */
export function CopyButton({
  text,
  label = 'Copy',
  className = ''
}: {
  text: string
  label?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = () => {
    void bridge()
      .invoke('clipboard:writeText', { text })
      .then(() => {
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), 1500)
      })
  }

  return (
    <button
      type="button"
      onClick={copy}
      disabled={!text}
      className={`no-drag rounded px-1.5 py-0.5 text-[11px] text-neutral-400 hover:bg-white/10 hover:text-neutral-100 disabled:opacity-40 ${className}`}
    >
      {copied ? 'Copied' : label}
    </button>
  )
}

function CodeBlock({ code, label }: { code: string; label: string | undefined }) {
  const language = prismLanguage(label)
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-white/10 bg-black/40">
      <div className="flex items-center justify-between border-b border-white/5 px-2.5 py-0.5">
        <span className="text-[10px] tracking-wide text-neutral-500 uppercase">
          {label || 'code'}
        </span>
        <CopyButton text={code} />
      </div>
      <Highlight theme={themes.oneDark} code={code} language={language}>
        {({ tokens, getLineProps, getTokenProps }) => (
          <pre className="overlay-scroll overflow-x-auto px-3 py-2 font-mono text-[12px] leading-relaxed">
            {tokens.map((line, i) => (
              <div key={i} {...getLineProps({ line })}>
                {line.map((token, key) => (
                  <span key={key} {...getTokenProps({ token })} />
                ))}
              </div>
            ))}
          </pre>
        )}
      </Highlight>
    </div>
  )
}

const components: Components = {
  // Fenced code: react-markdown renders <pre><code class="language-x">…</code></pre>.
  pre: ({ children }) => {
    const child = Children.toArray(children)[0]
    if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
      const label = /language-(\S+)/.exec(child.props.className ?? '')?.[1]
      const code = String(child.props.children ?? '').replace(/\n$/, '')
      return <CodeBlock code={code} label={label} />
    }
    return <pre>{children}</pre>
  },
  // No navigation from the overlay: links show as text.
  a: ({ children }) => <span className="underline decoration-dotted">{children}</span>,
  // Remote images are blocked by the CSP anyway; show the alt text.
  img: ({ alt }) => (alt ? <span className="text-neutral-500">[{alt}]</span> : null),
  table: ({ children }) => (
    <div className="overlay-scroll my-2 overflow-x-auto">
      <table>{children}</table>
    </div>
  )
}

const plugins = [remarkGfm]

/** Answer markdown (GitHub flavoured), with highlighted code blocks. Raw HTML isn't rendered. */
export const AnswerMarkdown = memo(function AnswerMarkdown({ text }: { text: string }) {
  return (
    <div className="answer-md">
      <Markdown remarkPlugins={plugins} components={components}>
        {text}
      </Markdown>
    </div>
  )
})
