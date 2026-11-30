/**
 * Streaming answer markdown (GitHub flavoured). The text is split into top-level blocks
 * (blocks.ts); each block is parsed by its own memoized component, so while tokens stream only
 * the last block is re-parsed. Raw HTML isn't rendered.
 */
import { Children, isValidElement, memo, useMemo, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { splitBlocks } from './blocks'
import { CodeBlock } from './CodeBlock'
import { CopyButton } from './CopyButton'

export { CopyButton }

const plugins = [remarkGfm]

function componentsFor(complete: boolean): Components {
  return {
    // Fenced code: react-markdown renders <pre><code class="language-x">…</code></pre>.
    pre: ({ children }) => {
      const child = Children.toArray(children)[0]
      if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
        const label = /language-(\S+)/.exec(child.props.className ?? '')?.[1]
        const code = String(child.props.children ?? '').replace(/\n$/, '')
        return <CodeBlock code={code} label={label} complete={complete} />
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
}
const COMPLETE = componentsFor(true)
const STREAMING = componentsFor(false)

/** One block, parsed once per distinct text. */
const Block = memo(function Block({ text, complete }: { text: string; complete: boolean }) {
  return (
    <Markdown remarkPlugins={plugins} components={complete ? COMPLETE : STREAMING}>
      {text}
    </Markdown>
  )
})

export function AnswerMarkdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const blocks = useMemo(() => splitBlocks(text), [text])
  return (
    <div className="answer-md">
      {blocks.map((block, i) => (
        // Index keys: earlier blocks never change once a later one exists.
        <Block key={i} text={block} complete={!streaming || i < blocks.length - 1} />
      ))}
    </div>
  )
}
