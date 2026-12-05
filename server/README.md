# CallPilot cloud server

Fastify + TypeScript backend for "Use CallPilot cloud (account)" in the desktop app: Supabase
accounts, a metered proxy for answers / speech-to-text / embeddings / web search (the server
holds every API key), plans and credits, rate limits, and Stripe + Razorpay billing.

**Region:** deploy close to your users, because every answer's first token pays the round trip to
the server. `fly.toml` uses `bom` (Mumbai) for India; pick the matching region on Railway or Render.

```bash
cd server
npm install
cp .env.example .env      # fill in what you have; DEV_AUTH=1 lets you test without Supabase
npm run dev               # http://localhost:8787
npm test                  # 40 tests (memory store, fake providers, local upstreams, signed webhooks)
```

Without `SUPABASE_URL` the server uses an in-memory store (development only; production
refuses to start without Supabase).

## Endpoints

|                                                                                                   |                                                                                |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `GET /auth/login`                                                                                 | Browser sign-in page (email code or Google via Supabase)                       |
| `POST /auth/handoff` → `/auth/exchange`                                                           | Browser session → one-time code → `callpilot://auth?token=<code>` → app tokens |
| `POST /auth/refresh`                                                                              | New access token                                                               |
| `GET /account`                                                                                    | Plan, credits, 30-day usage, prices                                            |
| `PUT /account/auto-extend`                                                                        | Spend a credit automatically when a session's time runs out                    |
| `POST /usage/session/start` · `/usage/heartbeat` · `/usage/session/extend` · `/usage/session/end` | Metered listening (heartbeat every minute)                                     |
| `POST /llm/stream`                                                                                | Answers as server-sent events (`delta`, `usage`, `credits`, `done`)            |
| `POST /embeddings`                                                                                | Vectors (base64 float32)                                                       |
| `POST /search`                                                                                    | Web search: a short answer plus sources (OpenAI, Gemini or Perplexity)         |
| `POST /stt/token`                                                                                 | Short-lived provider token (Deepgram, AssemblyAI, OpenAI) or a proxy URL       |
| `GET /stt/proxy/:provider` (WebSocket)                                                            | Speech-to-text proxy (Speechmatics, and any provider whose token fails)        |
| `POST /billing/checkout`                                                                          | Hosted checkout URL (Stripe or Razorpay)                                       |
| `POST /webhooks/stripe` · `/webhooks/razorpay`                                                    | Signed webhooks → plan / credits                                               |

Every signed-in response carries `x-callpilot-credits` (JSON). The request/response types are in
`src/contract.ts`; the app keeps an identical copy (`src/shared/cloud.ts`, checked by a test).

## Proxy speed (target: < 30 ms added)

What happens between the app's request and the provider call:

- **Token check:** local. Supabase JWTs are verified against the cached JWKS.
- **Entitlement:** read from an in-memory cache per user (`src/gate.ts`): the account, the
  active session and today's usage.
  - An entry is fresh for 15 s. After that it's still served (for up to 2 minutes) while a
    refresh runs in the background, so steady traffic never waits on the database.
  - A cached refusal is never trusted. It's reloaded first, so someone who has just bought
    credits isn't blocked.
  - Routes that change the account or session (session start, heartbeat, extend, end,
    Auto-extend, `/account`) reload it.
  - The catch: losing access through a webhook (for example a cancelled subscription) can take
    up to 2 minutes to show.
- **Usage writes** happen after the response, off the request's path.
- **Provider connections:**
  - Each SDK client (Anthropic, OpenAI, Gemini) is created once and reused.
  - All outgoing calls share one keep-alive pool (undici, idle connections kept for up to a
    minute).
  - Every `WARM_INTERVAL_S` (20 s), a `HEAD` to each configured provider host keeps its TLS
    connection open, so a request never pays a fresh handshake (about 50–150 ms from Mumbai to a
    US host).
- **Streaming:**
  - `/llm/stream` relays each chunk as it arrives: headers are flushed at once, Nagle is off,
    and nothing is buffered.
  - A `: ping` comment every 15 s keeps idle connections alive while a model thinks.
  - If the app disconnects, the provider call is aborted.
- **Request bodies** are parsed as JSON, because the model list, size limits and metering need
  the body. Responses are never buffered.

Each proxy response carries `server-timing: proxy;dur=<ms>`, the time spent on the server before
the provider call (`/search` adds `upstream;dur=`). `/llm/stream` also logs `overheadMs` and
`upstreamFirstByteMs`.

A test (`proxy overhead` in `test/app.test.ts`) runs the server on a real port with a store where
every call takes 40 ms:

- The first request waits for one parallel round trip.
- The next one reaches the provider, and its first delta reaches the client, in under 30 ms.

## Plans

`src/plans.ts` (pure functions, unit tested):

- **Free trial:** 5 sessions × 10 minutes (new accounts).
- **Monthly / Yearly:** listening without blocks up to a fair-use cap (3,000 min/month).
- **Credits:** pay as you go; 1 credit = a 60-minute block; credits never expire.
- A session draws from the subscription, then the trial, then credits. When a block runs out,
  **Auto-extend** (or Extend) spends one credit for 60 more minutes; spending a credit always
  needs one of the two. Answers are capped per day (tokens) as abuse protection, and so are web
  searches (50 a day on the trial, 500 on a subscription, 300 with credits).
- **Metering** (`usage_events`):
  - `audio_minutes`: listening time, from the heartbeat.
  - `llm_tokens`: answers, plus the tokens web searches use.
  - `embedding_tokens`.
  - `search_requests`.
  - `stt_audio_seconds`: audio relayed by the speech-to-text proxy. It's for cost tracking
    only; listening is billed by the heartbeat.

## Setup

1. **Supabase:** create a project; run the files in `supabase/migrations/` in order (SQL editor
   or `supabase db push`). Auth → Providers: enable Email (OTP) and Google. Auth → URL
   configuration: add `{PUBLIC_URL}/auth/login` to the redirect URLs.
2. **Stripe:** create a product with a monthly and a yearly recurring price and a one-time
   "credit" price; put the price ids in `STRIPE_PRICE_*`. Add a webhook endpoint
   `{PUBLIC_URL}/webhooks/stripe` for `checkout.session.completed`, `invoice.paid`,
   `customer.subscription.updated`, `customer.subscription.deleted`.
3. **Razorpay:** create Monthly and Yearly plans (ids in `RAZORPAY_PLAN_*`); set the credit
   price in `RAZORPAY_CREDIT_PAISE`. Webhook `{PUBLIC_URL}/webhooks/razorpay` for
   `payment_link.paid`, `subscription.activated`, `subscription.charged`,
   `subscription.cancelled`, `subscription.completed`, `subscription.halted`.
4. **Provider keys:** `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`,
   `DEEPGRAM_API_KEY`, `ASSEMBLYAI_API_KEY`, `SPEECHMATICS_API_KEY`, `PERPLEXITY_API_KEY`
   (optional, for Perplexity search).

## Deploy

All three build the `Dockerfile` in this folder; set the variables from `.env.example` as
secrets (`NODE_ENV=production`, a long random `HANDOFF_SECRET`).

- **Railway:** New project → this repo → root directory `server`.
- **Render:** New → Blueprint (`render.yaml`).
- **Fly.io:** `fly launch --no-deploy` here, `fly secrets set …`, `fly deploy` (`fly.toml`).

Rate limits and the entitlement cache are in memory (per instance). If you run several instances,
back `src/rateLimit.ts` with a shared store such as Redis. Each instance's cache refreshes from
the database on its own.
