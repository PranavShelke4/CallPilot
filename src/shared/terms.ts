/**
 * Term chips: technical terms, company / product names and acronyms Them says, shown as small
 * chips under the answer (click or hover → a 1–2 line explanation and how it relates to the
 * user's experience). A fast heuristic plus the vocabulary list (the user's vocabulary, prep
 * pack and document terms): no model call to find them.
 *
 * Also the clipboard helper's check of what is worth offering to explain.
 */

export type TermKind = 'vocabulary' | 'acronym' | 'name' | 'technical'

export interface TermChip {
  term: string
  kind: TermKind
  /** Wall-clock ms of the latest mention. */
  lastSeen: number
  /** The sentence it was last said in (context for the explanation). */
  context: string
}

export interface TermExplanation {
  term: string
  /** 1–2 lines. */
  explanation: string
  /** How it relates to the user's experience, from their resume / profile; null when it doesn't. */
  relation: string | null
}

/** Chips shown at once (most recent first). */
export const MAX_TERM_CHIPS = 8
/** The longest text the explain request takes (a copied word or phrase, a term). */
export const MAX_EXPLAIN_TEXT = 300
/** How long the clipboard helper's "Explain?" chip stays. */
export const CLIPBOARD_CHIP_MS = 4000

/** Capitalised words that start sentences or are everyday words, not names. */
const COMMON_CAPS = new Set(
  (
    'I A An The This That These Those It Its We You They He She Our Your Their My Me Us ' +
    'And But Or So If When Where What Why How Who Which Whose Then Than Also Just Yes No Not ' +
    'Okay OK Ok Sure Right Well Great Good Thanks Thank Hi Hello Hey Please Sorry Maybe ' +
    'Can Could Would Should Will Do Does Did Is Are Was Were Be Been Have Has Had Let Lets ' +
    'Tell Walk Talk Give Say Think Know See Now Today Tomorrow Yesterday ' +
    'Monday Tuesday Wednesday Thursday Friday Saturday Sunday ' +
    'January February March April May June July August September October November December ' +
    'Mr Mrs Ms Dr Um Uh Oh Ah Like Actually Basically Really Very One Two Three First Second ' +
    'Next Last Every Some Any All Both Each Most Many Much More Again Here There'
  ).split(' ')
)

/** Upper-case words that aren't acronyms worth explaining. */
const COMMON_ACRONYMS = new Set(['I', 'A', 'OK', 'AM', 'PM', 'US', 'UK', 'TV', 'ID', 'OH', 'UM'])

/** Lower-case technical words (spoken without capitals in transcripts). */
const TECH_WORDS = new Set(
  (
    'kubernetes docker microservices microservice serverless idempotent idempotency ' +
    'sharding shard sharded replication failover latency throughput webhook webhooks ' +
    'oauth graphql postgres postgresql mongodb redis kafka terraform ansible jenkins ' +
    'nginx elasticsearch lambda middleware monorepo refactor refactoring cron caching ' +
    'containerization orchestration observability telemetry backpressure deduplication ' +
    'tokenization embeddings embedding transformer inference finetuning fine-tuning ' +
    'churn upsell onboarding runway arr mrr cac ltv roadmap backlog kanban scrum sprint ' +
    'okr okrs kpi kpis sla slas devops sre mlops etl pipeline pipelines regex mutex ' +
    'async concurrency deadlock heap stack recursion memoization hashmap hashing ' +
    'encryption decryption tls ssl jwt saml sso rbac cdn dns load-balancer typescript ' +
    'javascript python golang rust java kotlin swift react angular vue nodejs django ' +
    'flask spring rails graphql grpc protobuf websocket websockets'
  ).split(' ')
)

const WORD = /[A-Za-z][A-Za-z0-9.+#-]*[A-Za-z0-9+#]|[A-Za-z]/g

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Splits into sentences (keeps the text for context). */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

interface Found {
  term: string
  kind: TermKind
  context: string
}

/** Cleans a vocabulary entry; drops empty, single-letter and very long ones. */
function vocabTerm(entry: string): string | null {
  const t = entry.trim()
  return t.length >= 2 && t.length <= 40 ? t : null
}

/**
 * Terms in `text` (one utterance): vocabulary matches first, then acronyms (API, SLA, p95),
 * CamelCase / product names (PostgreSQL, GitHub), multi-word names mid-sentence (Google Cloud,
 * Goldman Sachs) and known technical words. In the order they first appear; no duplicates
 * (case-insensitive).
 */
export function extractTerms(text: string, vocabulary: readonly string[] = []): Found[] {
  const found: Found[] = []
  const seen = new Set<string>()
  const add = (term: string, kind: TermKind, context: string) => {
    const key = term.toLowerCase()
    if (seen.has(key)) return
    // A shorter term inside one already found ("Cloud" in "Google Cloud") isn't repeated.
    const inside = new RegExp(`(^|[^a-z0-9])${escapeRegExp(key)}([^a-z0-9]|$)`)
    if (found.some((f) => inside.test(f.term.toLowerCase()))) return
    seen.add(key)
    found.push({ term, kind, context })
  }

  const vocab = vocabulary.map(vocabTerm).filter((t): t is string => t !== null)
  for (const sentence of sentences(text)) {
    for (const v of vocab) {
      if (new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(v)}(?![A-Za-z0-9])`, 'i').test(sentence)) {
        add(v, 'vocabulary', sentence)
      }
    }

    const words = [...sentence.matchAll(WORD)].map((m) => ({ word: m[0], index: m.index }))
    for (let i = 0; i < words.length; i++) {
      const { word } = words[i]!
      const bare = word.replace(/[.]+$/, '')
      // Acronyms: API, SLAs, HTTP2, K8s.
      if (/^[A-Z][A-Z0-9]{1,6}s?$/.test(bare) && /[A-Z].*[A-Z0-9]/.test(bare)) {
        if (!COMMON_ACRONYMS.has(bare)) add(bare, 'acronym', sentence)
        continue
      }
      // p95, k8s, ec2, s3, web3.
      if (/^(p\d{2,3}|[a-z]{1,4}\d+[a-z]*)$/.test(bare)) {
        add(bare, 'technical', sentence)
        continue
      }
      // CamelCase / internal capitals: PostgreSQL, GitHub, iPhone, OpenAI.
      if (/^[A-Za-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/.test(bare) && /[a-z]/.test(bare)) {
        add(bare, 'name', sentence)
        continue
      }
      // Capitalised words not starting the sentence (and runs of them): Stripe, Google Cloud.
      if (/^[A-Z][a-z0-9+#.-]+$/.test(bare) && !COMMON_CAPS.has(bare)) {
        const startsSentence = i === 0 || /[:"“(]$/.test(sentence.slice(0, words[i]!.index).trim())
        let j = i
        const parts = [bare]
        while (
          j + 1 < words.length &&
          /^[A-Z][a-z0-9+#.-]*$/.test(words[j + 1]!.word) &&
          !COMMON_CAPS.has(words[j + 1]!.word) &&
          // Only words separated by a single space belong to one name.
          sentence.slice(words[j]!.index + words[j]!.word.length, words[j + 1]!.index) === ' '
        ) {
          parts.push(words[j + 1]!.word.replace(/[.]+$/, ''))
          j++
        }
        if (!startsSentence || parts.length > 1) add(parts.join(' '), 'name', sentence)
        i = j
        continue
      }
      if (TECH_WORDS.has(bare.toLowerCase())) add(bare, 'technical', sentence)
    }
  }
  return found
}

/**
 * The chips for a session: Them's segments are fed in as they change (partials and finals);
 * each segment's terms replace that segment's previous ones, so a partial's half-heard word
 * goes when the final corrects it. `chips()` is the most recent first, up to MAX_TERM_CHIPS.
 */
export class TermTracker {
  private bySegment = new Map<string, { at: number; found: Found[] }>()

  /** Returns true when the chips changed. */
  update(segmentId: string, text: string, at: number, vocabulary: readonly string[]): boolean {
    const before = this.signature()
    const found = extractTerms(text, vocabulary)
    if (found.length === 0) this.bySegment.delete(segmentId)
    else this.bySegment.set(segmentId, { at, found })
    return this.signature() !== before
  }

  remove(segmentId: string): boolean {
    return this.bySegment.delete(segmentId)
  }

  reset(): void {
    this.bySegment.clear()
  }

  chips(max = MAX_TERM_CHIPS): TermChip[] {
    const latest = new Map<string, TermChip>()
    for (const { at, found } of this.bySegment.values()) {
      for (const f of found) {
        const key = f.term.toLowerCase()
        const prev = latest.get(key)
        // Vocabulary spelling wins over the heuristic's.
        if (!prev || at >= prev.lastSeen) {
          latest.set(key, {
            term: prev?.kind === 'vocabulary' && f.kind !== 'vocabulary' ? prev.term : f.term,
            kind: prev?.kind === 'vocabulary' ? 'vocabulary' : f.kind,
            lastSeen: at,
            context: f.context
          })
        }
      }
    }
    return [...latest.values()].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, max)
  }

  private signature(): string {
    return this.chips()
      .map((c) => c.term)
      .join('\n')
  }
}

/**
 * Whether copied text is worth an "Explain?" chip: a word or a short phrase (not a paragraph,
 * code, a link, a number, or something that looks like a password or key).
 */
export function explainableClipboard(text: string): string | null {
  const t = text.trim().replace(/\s+/g, ' ')
  if (t.length < 2 || t.length > MAX_EXPLAIN_TEXT) return null
  if (text.split('\n').filter((l) => l.trim()).length > 3) return null
  if (!/\p{L}/u.test(t)) return null
  if (/^(https?:\/\/|www\.)\S+$/i.test(t) || /^\S+@\S+\.\S+$/.test(t)) return null
  if (/[{};]\s*$|=>|^\s*(const|let|var|function|import|def|class)\s/.test(t)) return null
  // One token with mixed case, digits and symbols, or a long run without vowels: a secret.
  if (!/\s/.test(t) && t.length >= 8) {
    const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z\d]/].filter((r) => r.test(t)).length
    if (classes >= 3 || (t.length >= 16 && /\d/.test(t))) return null
  }
  return t
}
