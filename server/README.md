# CallPilot cloud server

Fastify + TypeScript backend for "Use CallPilot cloud (account)" in the desktop app: Supabase
accounts, a metered proxy for answers / speech-to-text / embeddings (the server holds every
API key), plans and credits, rate limits, and Stripe + Razorpay billing.

```bash
cd server
npm install
cp .env.example .env      # fill in what you have; DEV_AUTH=1 lets you test without Supabase
npm run dev               # http://localhost:8787
npm test                  # 25 tests (memory store, fake providers, signed webhooks)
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
| `POST /stt/token`                                                                                 | Short-lived provider token (Deepgram, AssemblyAI, OpenAI) or a proxy URL       |
| `GET /stt/proxy/:provider` (WebSocket)                                                            | Speech-to-text proxy (Speechmatics, and any provider whose token fails)        |
| `POST /billing/checkout`                                                                          | Hosted checkout URL (Stripe or Razorpay)                                       |
| `POST /webhooks/stripe` · `/webhooks/razorpay`                                                    | Signed webhooks → plan / credits                                               |

Every signed-in response carries `x-callpilot-credits` (JSON). The request/response types are in
`src/contract.ts`; the app keeps an identical copy (`src/shared/cloud.ts`, checked by a test).

## Plans

`src/plans.ts` (pure functions, unit tested):

- **Free trial:** 5 sessions × 10 minutes (new accounts).
- **Monthly / Yearly:** listening without blocks up to a fair-use cap (3,000 min/month).
- **Credits:** pay as you go; 1 credit = a 60-minute block; credits never expire.
- A session draws from the subscription, then the trial, then credits. When a block runs out,
  **Auto-extend** (or Extend) spends one credit for 60 more minutes; spending a credit always
  needs one of the two. Answers are capped per day (tokens) as abuse protection.

## Setup

1. **Supabase:** create a project; run `supabase/migrations/0001_init.sql` (SQL editor or
   `supabase db push`). Auth → Providers: enable Email (OTP) and Google. Auth → URL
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
   `DEEPGRAM_API_KEY`, `ASSEMBLYAI_API_KEY`, `SPEECHMATICS_API_KEY`.

## Deploy

All three build the `Dockerfile` in this folder; set the variables from `.env.example` as
secrets (`NODE_ENV=production`, a long random `HANDOFF_SECRET`).

- **Railway:** New project → this repo → root directory `server`.
- **Render:** New → Blueprint (`render.yaml`).
- **Fly.io:** `fly launch --no-deploy` here, `fly secrets set …`, `fly deploy` (`fly.toml`).

Rate limits are in memory (per instance). If you run several instances, back
`src/rateLimit.ts` with a shared store such as Redis.
