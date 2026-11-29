import { useEffect, useState } from 'react'
import { bridge } from '../lib/bridge'
import { BARS, levelToBars } from './level'

/** System-audio level (the other people in the meeting), updated every 100 ms. */
export function LevelMeter() {
  const [lit, setLit] = useState(0)

  useEffect(
    () =>
      bridge().on('audio:level', ({ source, rms }) => {
        if (source === 'system') setLit(levelToBars(rms))
      }),
    []
  )

  return (
    <span
      className="flex h-3 items-end gap-[2px]"
      role="meter"
      aria-label="Meeting audio level"
      aria-valuemin={0}
      aria-valuemax={BARS}
      aria-valuenow={lit}
      title="Meeting audio level"
    >
      {Array.from({ length: BARS }, (_, i) => (
        <span
          key={i}
          className={`w-[3px] rounded-sm transition-colors duration-75 ${i < lit ? 'bg-emerald-400' : 'bg-white/15'}`}
          style={{ height: `${40 + i * 15}%` }}
        />
      ))}
    </span>
  )
}
