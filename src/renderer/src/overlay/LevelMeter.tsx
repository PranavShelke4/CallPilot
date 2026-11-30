import { useEffect, useState } from 'react'
import { SPEAKER_LABELS, type AudioSource } from '@shared/audio'
import { bridge } from '../lib/bridge'
import { BARS, levelToBars } from './level'

const LIT: Record<AudioSource, string> = { system: 'bg-emerald-400', mic: 'bg-sky-400' }
const DESCRIPTION: Record<AudioSource, string> = {
  system: 'Meeting audio level (Them)',
  mic: 'Microphone level (Me)'
}

/** Level of one audio stream, updated every 100 ms. */
export function LevelMeter({ source }: { source: AudioSource }) {
  const [lit, setLit] = useState(0)

  useEffect(
    () =>
      bridge()
        .stream('level')
        .onMessage((level) => {
          if (level.source === source) setLit(levelToBars(level.rms))
        }),
    [source]
  )

  return (
    <span className="flex items-center gap-1" title={DESCRIPTION[source]}>
      <span className="text-[10px] text-neutral-500">{SPEAKER_LABELS[source]}</span>
      <span
        className="flex h-3 items-end gap-[2px]"
        role="meter"
        aria-label={DESCRIPTION[source]}
        aria-valuemin={0}
        aria-valuemax={BARS}
        aria-valuenow={lit}
      >
        {Array.from({ length: BARS }, (_, i) => (
          <span
            key={i}
            className={`w-[3px] rounded-sm transition-colors duration-75 ${i < lit ? LIT[source] : 'bg-white/15'}`}
            style={{ height: `${40 + i * 15}%` }}
          />
        ))}
      </span>
    </span>
  )
}
