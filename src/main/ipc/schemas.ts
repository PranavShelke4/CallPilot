import { z } from 'zod'
import type { IpcInvokeChannel, IpcRequest } from '@shared/ipc'
import { KEY_PROVIDERS, MAX_KEY_LENGTH } from '@shared/keys'
import { SHORTCUT_ACTIONS, type ShortcutBindingsPatch } from '@shared/shortcuts'

/**
 * Runtime validation for every request payload coming from a renderer.
 *
 * The type annotation ties each schema to its request type in src/shared/ipc.ts,
 * so a missing channel or a schema that doesn't match its type fails to compile.
 * Use `z.strictObject` for object payloads so unknown keys are rejected.
 */

const provider = z.strictObject({ provider: z.enum(KEY_PROVIDERS) })

const accelerator = z.string().trim().min(1).max(64)

const shortcutBindingsPatch = z.strictObject(
  Object.fromEntries(
    SHORTCUT_ACTIONS.map((action) => [action, accelerator.nullable().optional()])
  ) as Record<(typeof SHORTCUT_ACTIONS)[number], z.ZodOptional<z.ZodNullable<typeof accelerator>>>
) satisfies z.ZodType<ShortcutBindingsPatch>

export const requestSchemas: { [C in IpcInvokeChannel]: z.ZodType<IpcRequest<C>> } = {
  'app:getVersion': z.undefined(),
  'app:getInfo': z.undefined(),
  'app:quit': z.undefined(),
  // Content checks (format, encryption) happen in the keystore, which returns clear messages.
  'keys:set': z.strictObject({
    provider: z.enum(KEY_PROVIDERS),
    key: z
      .string()
      .min(1)
      .max(MAX_KEY_LENGTH * 2)
  }),
  'keys:has': provider,
  'keys:delete': provider,
  'keys:test': provider,
  'overlay:hide': z.undefined(),
  'overlay:requestFocus': z.undefined(),
  'overlay:releaseFocus': z.strictObject({ restore: z.boolean() }),
  'settings:get': z.undefined(),
  'settings:update': z.strictObject({
    stealthMode: z.boolean().optional(),
    launchAtStartup: z.boolean().optional()
  }),
  'shortcuts:get': z.undefined(),
  'shortcuts:update': shortcutBindingsPatch,
  'shortcuts:reset': z.undefined(),
  'shortcuts:setRecording': z.strictObject({ recording: z.boolean() }),
  'stealth:getInfo': z.undefined(),
  'stealth:runCaptureTest': z.undefined(),
  'window:openSettings': z.undefined(),
  'window:closeSelf': z.undefined()
}
