/** Configuration from environment variables (see .env.example). */
import { z } from 'zod'

const optional = z.string().trim().min(1).optional()

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(8787),
  HOST: z.string().default('0.0.0.0'),
  /** Public base URL of this server, e.g. https://api.callpilot.app (used in links). */
  PUBLIC_URL: z.string().url().default('http://localhost:8787'),
  /** Deep link the browser login hands back to. */
  APP_DEEP_LINK: z.string().default('callpilot://auth'),

  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_ANON_KEY: optional,
  SUPABASE_SERVICE_ROLE_KEY: optional,
  /** Only for projects still on the legacy HS256 JWT secret; otherwise JWKS is used. */
  SUPABASE_JWT_SECRET: optional,
  /** Encrypts login handoffs at rest (32+ characters). */
  HANDOFF_SECRET: z.string().min(32).default('dev-only-handoff-secret-change-me-0123456789'),

  /** Local development only: sign-in without Supabase (refused in production). */
  DEV_AUTH: z.enum(['0', '1']).default('0'),
  DEV_JWT_SECRET: z.string().min(32).default('dev-only-jwt-secret-change-me-0123456789abcd'),

  ANTHROPIC_API_KEY: optional,
  OPENAI_API_KEY: optional,
  GEMINI_API_KEY: optional,
  DEEPGRAM_API_KEY: optional,
  ASSEMBLYAI_API_KEY: optional,
  SPEECHMATICS_API_KEY: optional,
  PERPLEXITY_API_KEY: optional,
  /** Tests only: point the provider SDKs at a local server. */
  ANTHROPIC_BASE_URL: z.string().url().optional(),
  OPENAI_BASE_URL: z.string().url().optional(),
  PERPLEXITY_BASE_URL: z.string().url().optional(),
  /** Seconds between warm-up requests to the providers (0 = off). */
  WARM_INTERVAL_S: z.coerce.number().int().min(0).default(20),

  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  STRIPE_PRICE_MONTHLY: optional,
  STRIPE_PRICE_YEARLY: optional,
  STRIPE_PRICE_CREDIT: optional,
  RAZORPAY_KEY_ID: optional,
  RAZORPAY_KEY_SECRET: optional,
  RAZORPAY_WEBHOOK_SECRET: optional,
  RAZORPAY_PLAN_MONTHLY: optional,
  RAZORPAY_PLAN_YEARLY: optional,
  /** Price of one credit in paise (₹1 = 100 paise). */
  RAZORPAY_CREDIT_PAISE: z.coerce.number().int().positive().default(14_900),
  /** Display prices for the Account tab (the gateways hold the real prices). */
  PRICE_MONTHLY_DISPLAY: z.string().default('$19 / ₹1,499'),
  PRICE_YEARLY_DISPLAY: z.string().default('$149 / ₹11,999'),
  PRICE_CREDIT_DISPLAY: z.string().default('$2 / ₹149'),

  /** Requests per minute. */
  RATE_LIMIT_IP: z.coerce.number().int().default(300),
  RATE_LIMIT_USER: z.coerce.number().int().default(120)
})

export type Config = z.infer<typeof schema>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = schema.parse(env)
  if (config.NODE_ENV === 'production') {
    const missing = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'].filter(
      (k) => !config[k as keyof Config]
    )
    if (missing.length) throw new Error(`Missing in production: ${missing.join(', ')}`)
    if (config.DEV_AUTH === '1') throw new Error('DEV_AUTH must be off in production')
    if (config.HANDOFF_SECRET.startsWith('dev-only'))
      throw new Error('Set HANDOFF_SECRET in production')
  }
  return config
}
