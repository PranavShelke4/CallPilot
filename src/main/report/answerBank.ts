/**
 * The answer bank: answers saved from the Session Report ("Save to answer bank") that the speed
 * pipeline shows at once when a later question matches (setting answerBankThreshold).
 *
 * Matching takes the better of two scores: text similarity (1 − normalised edit distance, no
 * network) and, when the entry has an embedding from the same model, cosine similarity of the
 * question embeddings. The lookup is awaited before an answer starts, so it's cheap: an empty
 * bank returns at once, a close text match skips the embedding, and the query embedding gets a
 * short time limit.
 */
import type { AnswerBank, BankHit } from '../speed/answerPipeline'
import { normalizedEditDistance } from '../speed/editDistance'
import { cosine } from '../rag/text'

export interface BankEntry {
  id: string
  question: string
  answer: string
  /** Question embedding, or null when embeddings weren't available on save. */
  embedding: number[] | null
  embedModel: string
}

export const BANK_EMBED_TIMEOUT_MS = 250
export const MAX_BANK_ENTRIES = 500

export const textSimilarity = (a: string, b: string): number => 1 - normalizedEditDistance(a, b)

/** The entry that best matches `question` (either score), or null for an empty bank. */
export function bestMatch(
  question: string,
  entries: readonly BankEntry[],
  query: { model: string; vector: ArrayLike<number> } | null
): BankHit | null {
  let best: BankHit | null = null
  for (const e of entries) {
    let score = textSimilarity(question, e.question)
    if (query && e.embedding && e.embedModel === query.model) {
      score = Math.max(score, cosine(query.vector, e.embedding))
    }
    if (!best || score > best.score) best = { question: e.question, answer: e.answer, score }
  }
  return best
}

export interface BankDeps {
  load(): Promise<BankEntry[]>
  /** The query's embedding, or null when embeddings aren't set up. */
  embed?(question: string, signal: AbortSignal): Promise<{ model: string; vector: Float32Array }>
  canEmbed?(): boolean
  /** The pipeline's threshold: a text match this good needs no embedding. */
  threshold(): number
  timeoutMs?: number
}

export class StoredAnswerBank implements AnswerBank {
  private cache: Promise<BankEntry[]> | null = null

  constructor(private readonly deps: BankDeps) {}

  /** Call after the bank changes (save, remove). */
  invalidate(): void {
    this.cache = null
  }

  private entries(): Promise<BankEntry[]> {
    if (!this.cache) {
      this.cache = this.deps.load().catch(() => {
        this.cache = null // no database now: try again next time
        return []
      })
    }
    return this.cache
  }

  async match(question: string): Promise<BankHit | null> {
    const entries = await this.entries()
    if (!entries.length || !question.trim()) return null
    const lexical = bestMatch(question, entries, null)
    if (lexical && lexical.score >= this.deps.threshold()) return lexical
    const embed = this.deps.embed
    if (!embed || !(this.deps.canEmbed?.() ?? true) || !entries.some((e) => e.embedding)) {
      return lexical
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.deps.timeoutMs ?? BANK_EMBED_TIMEOUT_MS)
    try {
      const query = await Promise.race([
        embed(question, controller.signal),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener('abort', () => reject(new Error('timeout')))
        )
      ])
      return bestMatch(question, entries, query)
    } catch {
      return lexical // slow or failing embeddings: the text match alone
    } finally {
      clearTimeout(timer)
    }
  }
}
