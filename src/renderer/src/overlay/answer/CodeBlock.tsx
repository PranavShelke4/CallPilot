import { memo, useEffect, useState } from 'react'
import { CopyButton } from './CopyButton'
import { MermaidDiagram } from './MermaidDiagram'
import { highlight } from './shiki'

/**
 * A fenced code block: Shiki highlighting once the block is complete (plain text while it
 * still streams), a copy button, and Mermaid diagrams rendered inline.
 */
export const CodeBlock = memo(function CodeBlock({
  code,
  label,
  complete
}: {
  code: string
  label: string | undefined
  complete: boolean
}) {
  const [html, setHtml] = useState<{ code: string; html: string } | null>(null)
  const isMermaid = label?.toLowerCase() === 'mermaid'

  useEffect(() => {
    if (!complete || isMermaid) return
    let alive = true
    highlight(code, label)
      .then((out) => {
        if (alive && out) setHtml({ code, html: out })
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [code, label, complete, isMermaid])

  if (isMermaid) {
    return complete ? (
      <MermaidDiagram code={code} />
    ) : (
      <p className="my-2 text-[11px] text-neutral-500">Drawing diagram…</p>
    )
  }

  const highlighted = html?.code === code ? html.html : null
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-white/10 bg-[#0d1117]">
      <div className="flex items-center justify-between border-b border-white/5 px-2.5 py-0.5">
        <span className="text-[10px] tracking-wide text-neutral-500 uppercase">
          {label || 'code'}
        </span>
        <CopyButton text={code} />
      </div>
      {highlighted ? (
        <div
          className="shiki-block overlay-scroll overflow-x-auto px-3 py-2 font-mono text-[12px] leading-relaxed"
          // Shiki output: the code, escaped, in styled spans.
          dangerouslySetInnerHTML={{ __html: highlighted }}
        />
      ) : (
        <pre className="overlay-scroll overflow-x-auto px-3 py-2 font-mono text-[12px] leading-relaxed text-neutral-200">
          {code}
        </pre>
      )}
    </div>
  )
})
