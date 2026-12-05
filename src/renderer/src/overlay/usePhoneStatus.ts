import { useEffect, useState } from 'react'
import type { PhoneStatus } from '@shared/phone'
import { bridge } from '../lib/bridge'

/** The phone link's status (Row 1's indicator, the pairing view), live. */
export function usePhoneStatus(): PhoneStatus | null {
  const [status, setStatus] = useState<PhoneStatus | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('phone:status')
      .then(setStatus)
      .catch(() => {})
    return bridge().on('phone:changed', setStatus)
  }, [])
  return status
}
