/**
 * Typed IPC contract: the single source of truth for renderer <-> main messages.
 *
 * To add a channel:
 *   1. Add its name to `IpcChannels` (invoke = request/response, events = main -> renderer).
 *   2. Add its payload types to `IpcInvokeMap` or `IpcEventMap`.
 *   3. Invoke channels only: add a zod request schema in src/main/ipc/schemas.ts and
 *      register a handler with `registerHandler()`. The compiler fails until both exist.
 *
 * The renderer then gets autocomplete for `window.callpilot.invoke('...')`.
 *
 * Security: never add a channel whose response carries secrets (API keys, tokens).
 * Provider credentials stay in the main process.
 *
 * Keep this file free of runtime dependencies. It is bundled into the sandboxed preload.
 */
import type { ShortcutActionEvent, ShortcutBindingsPatch, ShortcutsState } from './shortcuts'
import type { AppInfo, AppSettings, AppSettingsPatch, OverlayStatus } from './types'

/** Every channel name in the app. */
export const IpcChannels = {
  invoke: {
    AppGetVersion: 'app:getVersion',
    AppGetInfo: 'app:getInfo',
    AppQuit: 'app:quit',
    OverlayHide: 'overlay:hide',
    OverlayRequestFocus: 'overlay:requestFocus',
    OverlayReleaseFocus: 'overlay:releaseFocus',
    SettingsGet: 'settings:get',
    SettingsUpdate: 'settings:update',
    ShortcutsGet: 'shortcuts:get',
    ShortcutsUpdate: 'shortcuts:update',
    ShortcutsReset: 'shortcuts:reset',
    ShortcutsSetRecording: 'shortcuts:setRecording',
    WindowOpenSettings: 'window:openSettings',
    WindowCloseSelf: 'window:closeSelf'
  },
  events: {
    SettingsChanged: 'settings:changed',
    OverlayStatusChanged: 'overlay:statusChanged',
    OverlayClickThroughChanged: 'overlay:clickThroughChanged',
    OverlayFocusChanged: 'overlay:focusChanged',
    ShortcutAction: 'shortcut:action',
    ShortcutsChanged: 'shortcuts:changed'
  }
} as const

export type IpcInvokeChannel = (typeof IpcChannels.invoke)[keyof typeof IpcChannels.invoke]
export type IpcEventChannel = (typeof IpcChannels.events)[keyof typeof IpcChannels.events]

/** Request (renderer -> main) and response (main -> renderer) payloads per invoke channel. */
export interface IpcInvokeMap {
  'app:getVersion': { request: void; response: { version: string } }
  'app:getInfo': { request: void; response: AppInfo }
  'app:quit': { request: void; response: void }
  'overlay:hide': { request: void; response: void }
  /** Makes the overlay focusable and focuses it (the Ask box was clicked). */
  'overlay:requestFocus': { request: void; response: { focused: boolean } }
  /** Makes the overlay non-focusable again; `restore` gives focus back to the previous app. */
  'overlay:releaseFocus': { request: { restore: boolean }; response: void }
  'settings:get': { request: void; response: AppSettings }
  'settings:update': { request: AppSettingsPatch; response: AppSettings }
  'shortcuts:get': { request: void; response: ShortcutsState }
  /** Rejects if a binding is invalid or used by another action. */
  'shortcuts:update': { request: ShortcutBindingsPatch; response: ShortcutsState }
  'shortcuts:reset': { request: void; response: ShortcutsState }
  /** Pauses all global shortcuts while the settings page records a new key combination. */
  'shortcuts:setRecording': { request: { recording: boolean }; response: void }
  'window:openSettings': { request: void; response: void }
  'window:closeSelf': { request: void; response: void }
}

/** Payloads for main -> renderer push events. */
export interface IpcEventMap {
  /** Sent to every window after settings change. */
  'settings:changed': AppSettings
  /** Sent to the overlay when the assistant's status changes. */
  'overlay:statusChanged': { status: OverlayStatus }
  'overlay:clickThroughChanged': { enabled: boolean }
  /** The overlay gained or lost keyboard focus (e.g. the user clicked another app). */
  'overlay:focusChanged': { focused: boolean }
  /** Sent to the overlay each time a global shortcut fires. */
  'shortcut:action': ShortcutActionEvent
  /** Sent to every window when bindings or registration status change. */
  'shortcuts:changed': ShortcutsState
}

export type IpcRequest<C extends IpcInvokeChannel> = IpcInvokeMap[C]['request']
export type IpcResponse<C extends IpcInvokeChannel> = IpcInvokeMap[C]['response']
export type IpcEventPayload<C extends IpcEventChannel> = IpcEventMap[C]

/** `invoke(channel)` for channels without a payload, `invoke(channel, payload)` otherwise. */
export type IpcInvokeArgs<C extends IpcInvokeChannel> = [IpcRequest<C>] extends [void]
  ? [payload?: undefined]
  : [payload: IpcRequest<C>]

export type IpcEventListener<C extends IpcEventChannel> = (payload: IpcEventPayload<C>) => void

/** The API the preload exposes as `window.callpilot`. */
export interface CallPilotBridge {
  invoke<C extends IpcInvokeChannel>(channel: C, ...args: IpcInvokeArgs<C>): Promise<IpcResponse<C>>
  /** Subscribe to a main -> renderer event. Returns an unsubscribe function. */
  on<C extends IpcEventChannel>(channel: C, listener: IpcEventListener<C>): () => void
  off<C extends IpcEventChannel>(channel: C, listener: IpcEventListener<C>): void
}

export const INVOKE_CHANNELS: readonly IpcInvokeChannel[] = Object.values(IpcChannels.invoke)
export const EVENT_CHANNELS: readonly IpcEventChannel[] = Object.values(IpcChannels.events)

export function isInvokeChannel(value: unknown): value is IpcInvokeChannel {
  return typeof value === 'string' && (INVOKE_CHANNELS as readonly string[]).includes(value)
}

export function isEventChannel(value: unknown): value is IpcEventChannel {
  return typeof value === 'string' && (EVENT_CHANNELS as readonly string[]).includes(value)
}

// Compile-time guards: the payload maps must cover exactly the channels in IpcChannels.
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const invokeMapIsExhaustive: Exact<keyof IpcInvokeMap, IpcInvokeChannel> = true
const eventMapIsExhaustive: Exact<keyof IpcEventMap, IpcEventChannel> = true
void invokeMapIsExhaustive
void eventMapIsExhaustive
