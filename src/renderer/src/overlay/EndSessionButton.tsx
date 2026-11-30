import { useState } from 'react'
import { bridge } from '../lib/bridge'

/** Ends the session: a new one starts and AI notes are written for the one that ended. */
export function EndSessionButton() {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      disabled={busy}
      title="End the session and write notes (summary, questions, action items)"
      onClick={() => {
        setBusy(true)
        void bridge()
          .invoke('session:end')
          .finally(() => setBusy(false))
      }}
      className="no-drag h-6 rounded-md px-1.5 text-[11px] font-medium text-neutral-400 hover:bg-white/10 hover:text-neutral-100 disabled:opacity-50"
    >
      {busy ? 'Ending…' : 'End'}
    </button>
  )
}
