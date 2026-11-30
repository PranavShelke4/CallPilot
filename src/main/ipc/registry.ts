import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import type { IpcInvokeChannel, IpcRequest, IpcResponse } from '@shared/ipc'
import { createLogger } from '../logger'
import { trustedOrigins } from '../windows/common'
import { requestSchemas } from './schemas'
import { ipcStats } from './stats'

const log = createLogger('ipc')

export type IpcHandler<C extends IpcInvokeChannel> = (
  payload: IpcRequest<C>,
  event: IpcMainInvokeEvent
) => IpcResponse<C> | Promise<IpcResponse<C>>

export class IpcValidationError extends Error {
  constructor(channel: IpcInvokeChannel, details: string) {
    super(`Invalid payload for "${channel}": ${details}`)
    this.name = 'IpcValidationError'
  }
}

const schemas: { [C in IpcInvokeChannel]: z.ZodType<IpcRequest<C>> } = requestSchemas
const registered = new Set<IpcInvokeChannel>()

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url
  if (!url) return false
  return trustedOrigins().some((origin) => url.startsWith(origin))
}

/**
 * Registers the main-process handler for an invoke channel.
 *
 * Every call is checked, in order:
 *   1. the sender must be one of the app's own pages
 *   2. the payload must pass the channel's zod schema (src/main/ipc/schemas.ts)
 * Only then does `fn` run, with the parsed payload. Failures are logged and
 * rethrown, so the renderer's `invoke()` promise rejects.
 */
export interface RegisterOptions {
  /** Skip the per-call debug log line (for high-frequency channels like audio chunks). */
  quiet?: boolean
}

export function registerHandler<C extends IpcInvokeChannel>(
  channel: C,
  fn: IpcHandler<C>,
  options: RegisterOptions = {}
): void {
  if (registered.has(channel)) {
    throw new Error(`IPC handler already registered for "${channel}"`)
  }
  const schema = schemas[channel]

  ipcMain.handle(channel, async (event, rawPayload: unknown) => {
    ipcStats.invokes++
    if (!isTrustedSender(event)) {
      log.warn(
        `Rejected "${channel}" from untrusted sender: ${event.senderFrame?.url ?? 'unknown'}`
      )
      throw new Error(`Rejected IPC call on "${channel}" from an untrusted sender`)
    }

    const parsed = schema.safeParse(rawPayload)
    if (!parsed.success) {
      const details = z.prettifyError(parsed.error)
      log.warn(`Invalid payload for "${channel}": ${details}`)
      throw new IpcValidationError(channel, details)
    }

    const started = performance.now()
    try {
      const result = await fn(parsed.data, event)
      if (!options.quiet) log.debug(`${channel} ok (${(performance.now() - started).toFixed(1)}ms)`)
      return result
    } catch (error) {
      log.error(`${channel} handler failed`, error)
      throw error
    }
  })

  registered.add(channel)
}
