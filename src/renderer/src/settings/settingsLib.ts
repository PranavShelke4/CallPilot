/** Settings window helpers (non-component exports, kept apart for fast refresh). */
import { useEffect, useState } from 'react'
import type { AnswerLength } from '@shared/answers'
import { DEPTH_LENGTH, DEPTHS, type Depth } from '@shared/wizard'
import { bridge } from '../lib/bridge'
import { notifySaved } from './saved'

export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export const WIDTH_PRESETS = [
  { value: 'compact', label: 'Compact', width: 600 },
  { value: 'standard', label: 'Standard', width: 760 },
  { value: 'wide', label: 'Wide', width: 960 }
] as const
export type WidthPreset = (typeof WIDTH_PRESETS)[number]['value']

export function nearestPreset(width: number): WidthPreset {
  let best: WidthPreset = 'standard'
  let gap = Infinity
  for (const p of WIDTH_PRESETS) {
    if (Math.abs(p.width - width) < gap) {
      gap = Math.abs(p.width - width)
      best = p.value
    }
  }
  return best
}

/** The overlay's current width as a preset; setting one resizes the overlay (centred). */
export function useOverlayWidth(): [number | null, (preset: WidthPreset) => void] {
  const [width, setWidth] = useState<number | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('overlay:getWidth')
      .then(setWidth)
      .catch(() => {})
  }, [])
  const set = (preset: WidthPreset) => {
    const target = WIDTH_PRESETS.find((p) => p.value === preset)!.width
    void bridge()
      .invoke('overlay:setWidth', { width: target })
      .then((w) => {
        setWidth(w)
        notifySaved()
      })
      .catch(() => {})
  }
  return [width, set]
}

export const depthOf = (length: AnswerLength): Depth =>
  DEPTHS.find((d) => DEPTH_LENGTH[d] === length) ?? 'standard'

export const MAX_LENGTH_OPTIONS = [
  { value: '0', label: 'Automatic (by depth)' },
  { value: '200', label: '200 tokens (~150 words)' },
  { value: '400', label: '400 tokens (~300 words)' },
  { value: '800', label: '800 tokens (~600 words)' },
  { value: '1600', label: '1,600 tokens (~1,200 words)' }
]
