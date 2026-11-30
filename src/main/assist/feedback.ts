/**
 * 👍 / 👎 on answers, kept for the voice profile: which answers sounded like the user and which
 * didn't. Stored locally in the data folder (voice-profile.json, newest 500 ratings).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'

export interface AnswerRating {
  id: string
  question: string
  /** The answer (first 1,000 characters). */
  answer: string
  rating: 1 | -1
  at: string
}

export const MAX_RATINGS = 500

function file(): string {
  return join(app.getPath('userData'), 'voice-profile.json')
}

export function readRatings(path = file()): AnswerRating[] {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { ratings?: AnswerRating[] }
    return Array.isArray(parsed.ratings) ? parsed.ratings : []
  } catch {
    return []
  }
}

/** Adds, changes or (rating null) removes the rating of an answer. */
export function saveRating(
  entry: { id: string; question: string; answer: string },
  rating: 1 | -1 | null,
  path = file(),
  max = MAX_RATINGS
): AnswerRating[] {
  const ratings = readRatings(path).filter((r) => r.id !== entry.id)
  if (rating !== null) {
    ratings.push({
      id: entry.id,
      question: entry.question,
      answer: entry.answer.slice(0, 1000),
      rating,
      at: new Date().toISOString()
    })
  }
  const kept = ratings.slice(-max)
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify({ version: 1, ratings: kept }, null, 2), 'utf8')
  renameSync(temp, path)
  return kept
}
