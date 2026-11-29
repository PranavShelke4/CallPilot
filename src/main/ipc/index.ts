import { app, BrowserWindow, clipboard } from 'electron'
import { IpcChannels } from '@shared/ipc'
import type { Platform } from '@shared/types'
import { APP_NAME } from '@shared/constants'
import {
  getMicState,
  handleAudioChunk,
  handleAudioStatus,
  saveDebugRecording,
  setMicMuted
} from '../audio'
import { deleteKey, getKeyStatus, setKey, testKey } from '../keys'
import { getLlmUsage, listLlmModels } from '../llm'
import { getAnswerHistory, regenerateAnswer, runAssist, stopAnswer } from '../assist'
import { getSettings, updateSettings } from '../settings'
import {
  getShortcutsState,
  resetShortcutBindings,
  setRecording,
  updateShortcutBindings
} from '../shortcuts'
import { getStealthInfo, runCaptureTest } from '../stealth'
import { getTranscriptSnapshot, runTranscriptionTest } from '../stt'
import {
  hideOverlay,
  openSettingsWindow,
  releaseOverlayFocus,
  requestOverlayFocus
} from '../windows'
import { pageOf } from '../windows/common'
import { registerHandler } from './registry'

const { invoke: ch } = IpcChannels

function currentPlatform(): Platform {
  const p = process.platform
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
}

/** Audio channels are only accepted from the hidden audio worker page. */
function fromAudioWorker(event: Electron.IpcMainInvokeEvent): void {
  if (pageOf(event.senderFrame?.url) !== 'audio') {
    throw new Error('Audio data is only accepted from the audio worker')
  }
}

export function registerIpcHandlers(): void {
  registerHandler(
    ch.AudioChunk,
    (chunk, event) => {
      fromAudioWorker(event)
      handleAudioChunk(chunk)
    },
    { quiet: true } // 10 per second
  )

  registerHandler(ch.AudioStatus, (status, event) => {
    fromAudioWorker(event)
    handleAudioStatus(status)
  })

  registerHandler(ch.AudioGetMicState, () => getMicState())

  registerHandler(ch.AudioSetMicMuted, ({ muted }) => setMicMuted(muted))

  registerHandler(ch.AudioSaveDebugRecording, () => saveDebugRecording())

  registerHandler(ch.AppGetVersion, () => ({ version: app.getVersion() }))

  registerHandler(ch.AppGetInfo, () => ({
    name: APP_NAME,
    platform: currentPlatform(),
    packaged: app.isPackaged
  }))

  registerHandler(ch.AppQuit, () => {
    app.quit()
  })

  // Key handlers never log or return the key itself.
  registerHandler(ch.KeysSet, ({ provider, key }) => setKey(provider, key))

  registerHandler(ch.KeysHas, ({ provider }) => getKeyStatus(provider))

  registerHandler(ch.KeysDelete, ({ provider }) => deleteKey(provider))

  registerHandler(ch.KeysTest, ({ provider }) => testKey(provider))

  registerHandler(ch.OverlayHide, () => {
    hideOverlay()
  })

  registerHandler(ch.OverlayRequestFocus, () => ({ focused: requestOverlayFocus() }))

  registerHandler(ch.OverlayReleaseFocus, ({ restore }) => {
    releaseOverlayFocus(restore)
  })

  registerHandler(ch.SettingsGet, () => getSettings())

  registerHandler(ch.SettingsUpdate, (patch) => updateSettings(patch))

  registerHandler(ch.ShortcutsGet, () => getShortcutsState())

  registerHandler(ch.ShortcutsUpdate, (patch) => updateShortcutBindings(patch))

  registerHandler(ch.ShortcutsReset, () => resetShortcutBindings())

  registerHandler(ch.ShortcutsSetRecording, ({ recording }, event) => {
    setRecording(recording, event.sender)
  })

  registerHandler(ch.StealthGetInfo, () => getStealthInfo())

  registerHandler(ch.StealthRunCaptureTest, () => runCaptureTest())

  registerHandler(ch.TranscriptGet, () => getTranscriptSnapshot())

  registerHandler(ch.SttRunTest, (_payload, event) => runTranscriptionTest(event.sender))

  registerHandler(ch.LlmListModels, ({ provider }) => listLlmModels(provider))

  registerHandler(ch.LlmGetUsage, () => getLlmUsage())

  registerHandler(ch.AssistRun, ({ question, source }) => ({ id: runAssist(question, source) }))

  registerHandler(ch.AssistStop, () => stopAnswer())

  registerHandler(ch.AssistRegenerate, ({ id, adjust }) => ({ id: regenerateAnswer(id, adjust) }))

  registerHandler(ch.AssistGetHistory, () => getAnswerHistory())

  registerHandler(ch.ClipboardWriteText, ({ text }) => clipboard.writeText(text))

  registerHandler(ch.WindowOpenSettings, () => {
    openSettingsWindow()
  })

  registerHandler(ch.WindowCloseSelf, (_payload, event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
}
