/**
 * One shared HTTP agent for every LLM provider SDK, so each request reuses a hot connection:
 *   - keep-alive: idle sockets stay open for a minute (TLS and DNS are paid once, at warm-up)
 *   - HTTP/2 where the server offers it (ALPN), so concurrent requests share one connection;
 *     HTTP/1.1 otherwise
 *
 * The SDKs (openai, @anthropic-ai/sdk, @google/genai) take a custom `fetch`; `llmFetch` is
 * undici's fetch bound to this agent.
 */
import { Agent, fetch as undiciFetch } from 'undici'

const agent = new Agent({
  allowH2: true,
  keepAliveTimeout: 60_000,
  keepAliveMaxTimeout: 10 * 60_000,
  connect: { timeout: 10_000 }
})

/** The agent behind llmFetch (tests and diagnostics). */
export function llmAgent(): Agent {
  return agent
}

/** fetch for the provider SDKs: same signature as the global fetch, on the shared agent. */
export const llmFetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
  undiciFetch(
    input as Parameters<typeof undiciFetch>[0],
    { ...(init as object), dispatcher: agent } as Parameters<typeof undiciFetch>[1]
  )) as unknown as typeof fetch
