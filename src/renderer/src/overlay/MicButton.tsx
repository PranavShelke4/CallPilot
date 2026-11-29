import { MicIcon, MicOffIcon } from '../components/icons'
import { bridge } from '../lib/bridge'

/** Mute/unmute the microphone. Muting releases the mic, so nothing is captured. */
export function MicButton({ muted }: { muted: boolean }) {
  const label = muted ? 'Unmute microphone' : 'Mute microphone'
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={muted}
      onClick={() => void bridge().invoke('audio:setMicMuted', { muted: !muted })}
      className={`no-drag grid h-6 w-6 place-items-center rounded-md transition-colors ${
        muted
          ? 'bg-red-500/80 text-white hover:bg-red-500'
          : 'text-neutral-400 hover:bg-white/10 hover:text-neutral-100'
      }`}
    >
      {muted ? <MicOffIcon /> : <MicIcon />}
    </button>
  )
}
