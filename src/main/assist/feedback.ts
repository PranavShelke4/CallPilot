/**
 * Feedback on answers, kept for the voice profile: 👍 / 👎 ratings, Shorter / Expand clicks and
 * answers edited in the Report, plus the preferences summarised from them. Stored locally in
 * the data folder (voice-profile.json; newest 500 ratings, 200 clicks, 100 edits).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import type { VoicePreferences } from '@shared/voice'

export interface AnswerRating {
  id: string
  question: string
  /** The answer (first 1,000 characters). */
  answer: string
  rating: 1 | -1
  at: string
}

/** A Shorter or Expand click on an answer: it was too long, or too short. */
export interface AnswerAdjustment {
  id: string
  question: string
  kind: 'shorter' | 'expand'
  at: string
}

/** An answer the user rewrote in the Report: what they'd rather say. */
export interface AnswerEdit {
  id: string
  question: string
  before: string
  after: string
  at: string
}

export interface VoiceProfileData {
  version: 2
  ratings: AnswerRating[]
  adjustments: AnswerAdjustment[]
  edits: AnswerEdit[]
  /** Every signal recorded so far, and the count when preferences were last summarised. */
  signals: number
  summarizedAt: number
  preferences: VoicePreferences | null
}

export const MAX_RATINGS = 500
export const MAX_ADJUSTMENTS = 200
export const MAX_EDITS = 100
const EDIT_CHARS = 1500

function file(): string {
  return join(app.getPath('userData'), 'voice-profile.json')
}

function empty(): VoiceProfileData {
  return {
    version: 2,
    ratings: [],
    adjustments: [],
    edits: [],
    signals: 0,
    summarizedAt: 0,
    preferences: null
  }
}

export function readVoiceProfile(path = file()): VoiceProfileData {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<VoiceProfileData>
    const data = empty()
    if (Array.isArray(parsed.ratings)) data.ratings = parsed.ratings
    if (Array.isArray(parsed.adjustments)) data.adjustments = parsed.adjustments
    if (Array.isArray(parsed.edits)) data.edits = parsed.edits
    // Version 1 files only had ratings: each counts as a signal.
    data.signals =
      typeof parsed.signals === 'number'
        ? parsed.signals
        : data.ratings.length + data.adjustments.length + data.edits.length
    data.summarizedAt = typeof parsed.summarizedAt === 'number' ? parsed.summarizedAt : 0
    data.preferences = parsed.preferences ?? null
    return data
  } catch {
    return empty()
  }
}

function write(data: VoiceProfileData, path: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8')
  renameSync(temp, path)
}

function update(path: string, change: (data: VoiceProfileData) => void): VoiceProfileData {
  const data = readVoiceProfile(path)
  change(data)
  write(data, path)
  return data
}

export function readRatings(path = file()): AnswerRating[] {
  return readVoiceProfile(path).ratings
}

/** Adds, changes or (rating null) removes the rating of an answer. */
export function saveRating(
  entry: { id: string; question: string; answer: string },
  rating: 1 | -1 | null,
  path = file(),
  max = MAX_RATINGS
): AnswerRating[] {
  return update(path, (data) => {
    data.ratings = data.ratings.filter((r) => r.id !== entry.id)
    if (rating === null) return
    data.ratings.push({
      id: entry.id,
      question: entry.question,
      answer: entry.answer.slice(0, 1000),
      rating,
      at: new Date().toISOString()
    })
    data.ratings = data.ratings.slice(-max)
    data.signals++
  }).ratings
}

/** A Shorter / Expand click. */
export function saveAdjustment(
  entry: { id: string; question: string },
  kind: AnswerAdjustment['kind'],
  path = file()
): VoiceProfileData {
  return update(path, (data) => {
    data.adjustments.push({ ...entry, kind, at: new Date().toISOString() })
    data.adjustments = data.adjustments.slice(-MAX_ADJUSTMENTS)
    data.signals++
  })
}

/** An answer rewritten in the Report (the latest edit of an answer replaces earlier ones). */
export function saveEdit(
  entry: { id: string; question: string; before: string; after: string },
  path = file()
): VoiceProfileData {
  return update(path, (data) => {
    data.edits = data.edits.filter((e) => e.id !== entry.id)
    data.edits.push({
      id: entry.id,
      question: entry.question,
      before: entry.before.slice(0, EDIT_CHARS),
      after: entry.after.slice(0, EDIT_CHARS),
      at: new Date().toISOString()
    })
    data.edits = data.edits.slice(-MAX_EDITS)
    data.signals++
  })
}

/** Saves newly summarised preferences (counting the signals they cover as summarised). */
export function savePreferences(
  preferences: VoicePreferences | null,
  summarizedAt: number,
  path = file()
): VoiceProfileData {
  return update(path, (data) => {
    data.preferences = preferences
    data.summarizedAt = summarizedAt
  })
}
