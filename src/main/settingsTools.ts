/**
 * Settings window tools: speed diagnostics, the voice profile summary, the 10-second audio
 * test, delete all data, export / reset settings, and the logs folder.
 */
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, shell } from 'electron'
import type { AudioSource } from '@shared/audio'
import { DEFAULT_SETTINGS } from '@shared/types'
import { getAppState } from './appState'
import { readVoiceProfile } from './assist/feedback'
import { SUMMARY_EVERY } from '@shared/voice'
import type { VoiceProfileView } from '@shared/ipc'
import { onAudioChunk, startTestCapture, stopTestCapture } from './audio'
import { encodeWav } from './audio/wav'
import { getDb } from './db/mongo'
import type { LatencyDiagnostics } from '@shared/latency'
import { primarySttProvider, TURN_PROVIDERS } from '@shared/stt'
import { getWarmTtft, measureProviderTtft } from './llm'
import { speedTips, stageStats } from './speed/diagnostics'
import { badgeMs, timeline } from './speed/timeline'
import { createLogger, logDirectory } from './logger'
import { screenshotFolder } from './screenshot'
import { getSettings, updateSettings } from './settings'

const log = createLogger('settings-tools')

/**
 * Settings › Speed › Diagnostics: p50/p95 per stage over the last 50 answers, providers' warm
 * time to first token, and tips.
 */
export function latencyDiagnostics(): LatencyDiagnostics {
  const rows = timeline.recent(50)
  const stages = stageStats(rows)
  const warm = getWarmTtft()
  return {
    answers: rows.length,
    stages,
    badges: rows.map(badgeMs).filter((v): v is number => v !== null),
    warm,
    tips: speedTips({
      warm,
      stages,
      modelTurnDetection: TURN_PROVIDERS.includes(primarySttProvider(getSettings()))
    })
  }
}

/** Measures every configured provider's warm time to first token, then reports as above. */
export async function measureProvidersDiagnostics(): Promise<LatencyDiagnostics> {
  await measureProviderTtft()
  return latencyDiagnostics()
}

export function voiceProfileSummary(): VoiceProfileView {
  const data = readVoiceProfile()
  const ratings = data.ratings
  return {
    learned: data.preferences,
    untilNext: Math.max(1, SUMMARY_EVERY - (data.signals - data.summarizedAt)),
    liked: ratings.filter((r) => r.rating === 1).length,
    disliked: ratings.filter((r) => r.rating === -1).length,
    recent: ratings
      .slice(-5)
      .reverse()
      .map((r) => ({ question: r.question, rating: r.rating, at: r.at }))
  }
}

let testing = false

/** Records `seconds` of one source (not while listening) and returns it as a WAV file. */
export async function recordAudioTest(source: AudioSource, seconds = 10): Promise<Uint8Array> {
  if (getAppState().listening)
    throw new Error('Stop listening first: the test uses the same capture.')
  if (testing) throw new Error('A test is already recording.')
  testing = true
  const chunks: Int16Array[] = []
  const off = onAudioChunk((c) => {
    if (c.source === source) chunks.push(c.pcm.slice())
  })
  try {
    startTestCapture(source)
    await new Promise((r) => setTimeout(r, seconds * 1000))
  } finally {
    stopTestCapture(source)
    off()
    testing = false
  }
  const total = chunks.reduce((n, c) => n + c.length, 0)
  if (total === 0)
    throw new Error(
      `Nothing was captured from the ${source === 'mic' ? 'microphone' : 'system audio'}.`
    )
  const all = new Int16Array(total)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.length
  }
  return encodeWav(all)
}

/**
 * Deletes every saved session, transcript, answer, document, resume and prep item (MongoDB),
 * plus local screenshots, the voice profile and the profile document. Settings and API keys stay.
 */
export async function deleteAllData(): Promise<{ deleted: number }> {
  let deleted = 0
  const db = await getDb()
  if (db) {
    for (const name of [
      'sessions',
      'transcript_segments',
      'answers',
      'documents',
      'chunks',
      'resumes',
      'prep_items'
    ]) {
      deleted += (await db.collection(name).deleteMany({})).deletedCount
    }
  }
  const userData = app.getPath('userData')
  for (const path of [
    screenshotFolder(),
    join(userData, 'voice-profile.json'),
    join(userData, 'profile.json')
  ]) {
    if (existsSync(path)) rmSync(path, { recursive: true, force: true })
  }
  log.warn(`Deleted all data (${deleted} records)`)
  return { deleted }
}

/** Writes the settings (no keys) to the Downloads folder. Returns the file path. */
export function exportSettings(): string {
  const stamp = new Date().toISOString().slice(0, 10)
  const path = join(app.getPath('downloads'), `callpilot-settings-${stamp}.json`)
  writeFileSync(
    path,
    JSON.stringify(
      { app: 'CallPilot', version: app.getVersion(), settings: getSettings() },
      null,
      2
    )
  )
  return path
}

/** Back to the default settings (API keys, shortcuts and data are kept). */
export function resetSettings(): void {
  updateSettings({ ...DEFAULT_SETTINGS })
  log.warn('Settings reset to defaults')
}

export async function openLogsFolder(): Promise<void> {
  await shell.openPath(logDirectory())
}
