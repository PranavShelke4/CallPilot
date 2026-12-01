/**
 * Dev only: a mock answer stream, so the answer panel can be seen working without an AI key.
 * While on, every answer (Answer, Ask, Shorter, Deeper…) streams one of these canned markdown
 * answers token by token through the real pipeline (history, latency badge, states).
 *
 * Toggled from the overlay's ⋮ menu ("Mock answers (dev)"). Never used in packaged builds.
 */
import { app } from 'electron'
import { LlmError, type LlmProvider, type LlmStreamRequest } from '../llm/types'

const ANSWERS = [
  `I'd design it as a **token bucket per API key**, stored in Redis.

- **Why a token bucket:** it allows short bursts but enforces the average rate.
- **Where:** an edge middleware checks and decrements the bucket in one Lua script, so it's atomic.
- **Limits:** 100 requests/minute per key, burst of 20; return \`429\` with \`Retry-After\`.
- **Scale:** shard keys across Redis nodes; a local in-memory cache absorbs hot keys.

\`\`\`python
def allow(key: str, now: float) -> bool:
    tokens, last = redis.hmget(key, "tokens", "last")
    tokens = min(CAPACITY, float(tokens or CAPACITY) + (now - float(last or now)) * RATE)
    if tokens < 1:
        return False
    redis.hset(key, mapping={"tokens": tokens - 1, "last": now})
    return True
\`\`\`

\`\`\`mermaid
flowchart LR
  Client --> Edge[API gateway]
  Edge -->|check bucket| Redis[(Redis)]
  Edge -->|allowed| Service
  Edge -->|429| Client
\`\`\`
`,
  `We moved billing to **Postgres** with zero downtime using dual writes.

1. **Dual write:** the app wrote to both the old store and Postgres behind a feature flag.
2. **Backfill:** a background job copied history in batches with checksums per batch.
3. **Verify:** a shadow reader compared results for a week (mismatch rate under 0.01%).
4. **Cut over:** reads switched per tenant, then the old writes were turned off.

The key trade-off was **write latency** (about +8 ms p95) during the dual-write window, which we accepted for a safe rollback path.`,
  `Short version: I'm looking for **larger-scale systems** and more ownership.

- At my current company the platform is stable, so most work is maintenance.
- I want to work on problems like your **multi-region API** and the growth you described.
- I'm leaving on good terms; my team knows I'm exploring.`
]

let enabled = false
let next = 0

export function isMockAnswers(): boolean {
  return enabled
}

export function setMockAnswers(on: boolean): boolean {
  if (app.isPackaged) throw new Error('Mock answers are only available in development')
  enabled = on
  return enabled
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new LlmError('aborted', 'Cancelled'))
      },
      { once: true }
    )
  })

/** Streams a canned answer in small tokens (~25 ms apart) after a short "thinking" delay. */
export class MockLlmProvider implements LlmProvider {
  async warm(): Promise<number> {
    return 0
  }

  async *stream(req: LlmStreamRequest): AsyncIterable<string> {
    // The question check (stage 2) and session notes get a plain reply.
    if (req.system.includes('You check one utterance')) {
      yield '{"isQuestion": false, "cleanedQuestion": ""}'
      return
    }
    const deep = req.system.includes('Go deeper')
    const text = ANSWERS[next++ % ANSWERS.length]!
    await sleep(350 + Math.random() * 400, req.signal)
    const tokens =
      (deep
        ? `${text}\n\n**Going deeper:** each step had a rollback plan and an owner, and we measured p95 latency before and after every change.`
        : text
      ).match(/\s*\S+/g) ?? []
    for (const token of tokens) {
      yield token
      await sleep(18 + Math.random() * 20, req.signal)
    }
    req.onUsage?.({ inputTokens: 1200, outputTokens: tokens.length })
  }

  async listModels(): Promise<string[]> {
    return ['mock']
  }

  supportsVision(): boolean {
    return true
  }
}
