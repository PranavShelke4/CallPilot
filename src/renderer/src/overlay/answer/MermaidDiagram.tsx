import { useEffect, useState } from 'react'
import { CopyButton } from './CopyButton'

type MermaidApi = (typeof import('mermaid'))['default']

let mermaidPromise: Promise<MermaidApi> | null = null
let counter = 0

/** Loads mermaid on first use (it's large) and configures it once. */
function loadMermaid(): Promise<MermaidApi> {
  mermaidPromise ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'dark',
      securityLevel: 'strict', // sanitised SVG, no click handlers or HTML labels
      fontFamily: 'Segoe UI, system-ui, sans-serif',
      flowchart: { htmlLabels: false }
    })
    return mermaid
  })
  return mermaidPromise
}

/**
 * A ```mermaid block drawn as a diagram. While the answer streams the flowchart is
 * incomplete and won't parse, so rendering waits for the text to settle and shows the
 * source until it succeeds.
 */
export function MermaidDiagram({ code }: { code: string }) {
  const [svg, setSvg] = useState<string | null>(null)
  const [pending, setPending] = useState(true)
  const [showCode, setShowCode] = useState(false)

  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const mermaid = await loadMermaid()
          await mermaid.parse(code)
          const { svg: drawn } = await mermaid.render(`mermaid-${++counter}`, code)
          if (!cancelled) {
            setSvg(drawn)
            setPending(false)
          }
        } catch {
          if (!cancelled) setPending(true)
        }
      })()
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [code])

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-white/10 bg-black/30">
      <div className="flex items-center justify-between border-b border-white/5 px-2.5 py-0.5">
        <span className="text-[10px] tracking-wide text-neutral-500 uppercase">diagram</span>
        <span className="flex items-center gap-1">
          {svg && (
            <button
              type="button"
              onClick={() => setShowCode(!showCode)}
              className="no-drag rounded px-1.5 py-0.5 text-[11px] text-neutral-400 hover:bg-white/10 hover:text-neutral-100"
            >
              {showCode ? 'Diagram' : 'Code'}
            </button>
          )}
          <CopyButton text={code} />
        </span>
      </div>
      {svg && !showCode ? (
        <div
          className="mermaid-svg overlay-scroll overflow-x-auto p-2"
          // Rendered by mermaid with securityLevel 'strict' (sanitised SVG).
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div>
          {pending && !svg && (
            <p className="px-3 pt-2 text-[11px] text-neutral-500">
              The diagram appears when the flowchart is complete…
            </p>
          )}
          <pre className="overlay-scroll overflow-x-auto px-3 py-2 font-mono text-[12px] leading-relaxed text-neutral-300">
            {code}
          </pre>
        </div>
      )}
    </div>
  )
}
