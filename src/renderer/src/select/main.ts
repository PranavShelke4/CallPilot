/**
 * Region select layer for Screenshot and ask: drag a rectangle, or press Esc (or just click)
 * for the full screen. Reports in CSS pixels, which are the display's DIPs.
 */
import type { ScreenRect } from '@shared/attachments'

const box = document.getElementById('box') as HTMLDivElement
const hint = document.getElementById('hint') as HTMLDivElement
let start: { x: number; y: number } | null = null
let sent = false

function send(rect: ScreenRect | null): void {
  if (sent) return
  sent = true
  void window.callpilot.invoke('screenshot:selection', { rect })
}

function rectFrom(a: { x: number; y: number }, b: { x: number; y: number }): ScreenRect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y)
  }
}

window.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return
  start = { x: event.clientX, y: event.clientY }
  hint.style.display = 'none'
})

window.addEventListener('mousemove', (event) => {
  if (!start) return
  const r = rectFrom(start, { x: event.clientX, y: event.clientY })
  Object.assign(box.style, {
    display: 'block',
    left: `${r.x}px`,
    top: `${r.y}px`,
    width: `${r.width}px`,
    height: `${r.height}px`
  })
})

window.addEventListener('mouseup', (event) => {
  if (!start) return
  const r = rectFrom(start, { x: event.clientX, y: event.clientY })
  start = null
  // A click (no real drag) means the full screen.
  send(r.width < 8 || r.height < 8 ? null : r)
})

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') send(null)
})
