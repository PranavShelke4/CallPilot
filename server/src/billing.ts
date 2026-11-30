/**
 * Billing: hosted checkout pages and webhooks.
 *
 *   Stripe (international): Checkout Sessions (subscription for Monthly/Yearly, one-time
 *     payment for credits); webhook signature checked with STRIPE_WEBHOOK_SECRET.
 *   Razorpay (India: UPI, cards): Subscriptions (Monthly/Yearly) and Payment Links (credits);
 *     webhook signature = HMAC-SHA256 of the raw body with RAZORPAY_WEBHOOK_SECRET.
 *
 * Webhooks are the only thing that changes plans and credits, and each gateway event is
 * recorded once (payments.event_id), so retried webhooks never add credits twice.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import Stripe from 'stripe'
import type { Config } from './config.js'
import type { CheckoutBody } from './contract.js'
import { renewPeriod, type Account } from './plans.js'
import type { Store } from './store.js'

export class BillingError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message)
  }
}

const MONTH_MS = 30 * 86_400_000
const YEAR_MS = 365 * 86_400_000

/** Credits bought: added to the balance; the plan shows "credits" unless subscribed. */
export function addCredits(a: Account, quantity: number): Account {
  const subscribed = (a.plan === 'monthly' || a.plan === 'yearly') && a.planStatus === 'active'
  return {
    ...a,
    credits: a.credits + quantity,
    ...(subscribed ? {} : { plan: 'credits' as const, planStatus: 'active' as const })
  }
}

function endSubscription(a: Account, status: 'canceled' | 'past_due'): Account {
  if (status === 'past_due') return { ...a, planStatus: 'past_due' }
  return {
    ...a,
    plan: a.credits > 0 ? 'credits' : 'none',
    planStatus: a.credits > 0 ? 'active' : 'canceled',
    periodEndsAt: null,
    stripeSubscriptionId: null,
    razorpaySubscriptionId: null
  }
}

export interface Billing {
  checkout(user: { id: string; email: string }, body: CheckoutBody): Promise<string>
  stripeWebhook(rawBody: Buffer, signature: string | undefined): Promise<string>
  razorpayWebhook(
    rawBody: Buffer,
    signature: string | undefined,
    eventId: string | undefined
  ): Promise<string>
}

export function createBilling(
  config: Config,
  store: Store,
  deps: { fetch?: typeof fetch; now?: () => Date } = {}
): Billing {
  const http = deps.fetch ?? fetch
  const now = deps.now ?? (() => new Date())
  const stripe = config.STRIPE_SECRET_KEY ? new Stripe(config.STRIPE_SECRET_KEY) : null
  const doneUrl = (status: string) => `${config.PUBLIC_URL}/billing/done?status=${status}`

  async function razorpay(path: string, body: unknown): Promise<Record<string, unknown>> {
    if (!config.RAZORPAY_KEY_ID || !config.RAZORPAY_KEY_SECRET)
      throw new BillingError('Razorpay is not configured', 503)
    const res = await http(`https://api.razorpay.com/v1/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.RAZORPAY_KEY_ID}:${config.RAZORPAY_KEY_SECRET}`).toString('base64')}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok)
      throw new BillingError(
        `Razorpay: ${(data['error'] as { description?: string } | undefined)?.description ?? res.status}`,
        502
      )
    return data
  }

  /** Applies a change to the account a payment belongs to, once per gateway event. */
  async function applyOnce(
    eventId: string,
    gateway: 'stripe' | 'razorpay',
    userId: string,
    product: string,
    amount: number | null,
    currency: string | null,
    reference: string | null,
    change: (a: Account) => Account
  ): Promise<string> {
    const fresh = await store.recordPayment({
      eventId,
      gateway,
      userId,
      product,
      amount,
      currency,
      reference
    })
    if (!fresh) return 'duplicate'
    await store.updateAccount(userId, '', change)
    return 'applied'
  }

  return {
    async checkout(user, body) {
      const quantity =
        body.product === 'credits' ? Math.max(1, Math.min(100, body.quantity ?? 1)) : 1
      const notes = { userId: user.id, product: body.product, quantity: String(quantity) }

      if (body.gateway === 'stripe') {
        if (!stripe) throw new BillingError('Stripe is not configured', 503)
        const price = {
          monthly: config.STRIPE_PRICE_MONTHLY,
          yearly: config.STRIPE_PRICE_YEARLY,
          credits: config.STRIPE_PRICE_CREDIT
        }[body.product]
        if (!price) throw new BillingError(`No Stripe price set for ${body.product}`, 503)
        const subscription = body.product !== 'credits'
        const session = await stripe.checkout.sessions.create({
          mode: subscription ? 'subscription' : 'payment',
          line_items: [{ price, quantity }],
          client_reference_id: user.id,
          ...(user.email ? { customer_email: user.email } : {}),
          metadata: notes,
          ...(subscription
            ? { subscription_data: { metadata: notes } }
            : { payment_intent_data: { metadata: notes } }),
          success_url: doneUrl('success'),
          cancel_url: doneUrl('cancelled')
        })
        if (!session.url) throw new BillingError('Stripe did not return a checkout page', 502)
        return session.url
      }

      if (body.product === 'credits') {
        const link = await razorpay('payment_links', {
          amount: config.RAZORPAY_CREDIT_PAISE * quantity,
          currency: 'INR',
          description: `CallPilot: ${quantity} credit${quantity === 1 ? '' : 's'} (60 min each)`,
          ...(user.email ? { customer: { email: user.email } } : {}),
          notify: { email: false, sms: false },
          callback_url: doneUrl('success'),
          callback_method: 'get',
          notes
        })
        return String(link['short_url'])
      }
      const plan =
        body.product === 'monthly' ? config.RAZORPAY_PLAN_MONTHLY : config.RAZORPAY_PLAN_YEARLY
      if (!plan) throw new BillingError(`No Razorpay plan set for ${body.product}`, 503)
      const sub = await razorpay('subscriptions', {
        plan_id: plan,
        total_count: body.product === 'monthly' ? 120 : 10,
        customer_notify: 1,
        notes
      })
      return String(sub['short_url'])
    },

    async stripeWebhook(rawBody, signature) {
      if (!stripe || !config.STRIPE_WEBHOOK_SECRET)
        throw new BillingError('Stripe is not configured', 503)
      let event: Stripe.Event
      try {
        event = stripe.webhooks.constructEvent(
          rawBody,
          signature ?? '',
          config.STRIPE_WEBHOOK_SECRET
        )
      } catch {
        throw new BillingError('Invalid Stripe signature', 400)
      }
      if (event.type === 'checkout.session.completed') {
        const s = event.data.object
        const userId = s.client_reference_id ?? s.metadata?.['userId']
        if (!userId) return 'ignored'
        const product = s.metadata?.['product'] ?? ''
        if (product === 'credits') {
          if (s.payment_status !== 'paid') return 'ignored'
          const quantity = Number(s.metadata?.['quantity'] ?? 1)
          return applyOnce(
            event.id,
            'stripe',
            userId,
            product,
            s.amount_total,
            s.currency,
            s.id,
            (a) => ({
              ...addCredits(a, quantity),
              stripeCustomerId: typeof s.customer === 'string' ? s.customer : a.stripeCustomerId
            })
          )
        }
        if (product === 'monthly' || product === 'yearly') {
          const subscriptionId =
            typeof s.subscription === 'string' ? s.subscription : (s.subscription?.id ?? null)
          return applyOnce(
            event.id,
            'stripe',
            userId,
            product,
            s.amount_total,
            s.currency,
            subscriptionId,
            (a) => ({
              ...renewPeriod(
                a,
                product,
                new Date(now().getTime() + (product === 'monthly' ? MONTH_MS : YEAR_MS))
              ),
              stripeSubscriptionId: subscriptionId,
              stripeCustomerId: typeof s.customer === 'string' ? s.customer : a.stripeCustomerId
            })
          )
        }
        return 'ignored'
      }
      if (event.type === 'invoice.paid') {
        const invoice = event.data.object
        if (invoice.billing_reason !== 'subscription_cycle') return 'ignored'
        const customer = typeof invoice.customer === 'string' ? invoice.customer : null
        const account = customer ? await store.findAccount('stripeCustomerId', customer) : null
        if (!account || (account.plan !== 'monthly' && account.plan !== 'yearly')) return 'ignored'
        const periodEnd = new Date((invoice.lines.data[0]?.period.end ?? 0) * 1000)
        return applyOnce(
          event.id,
          'stripe',
          account.userId,
          account.plan,
          invoice.amount_paid,
          invoice.currency,
          invoice.id ?? null,
          (a) => renewPeriod(a, a.plan === 'yearly' ? 'yearly' : 'monthly', periodEnd)
        )
      }
      if (
        event.type === 'customer.subscription.deleted' ||
        event.type === 'customer.subscription.updated'
      ) {
        const sub = event.data.object
        const account = await store.findAccount('stripeSubscriptionId', sub.id)
        if (!account) return 'ignored'
        const status =
          event.type === 'customer.subscription.deleted' || sub.status === 'canceled'
            ? 'canceled'
            : sub.status === 'past_due' || sub.status === 'unpaid'
              ? 'past_due'
              : null
        if (!status) return 'ignored'
        return applyOnce(
          event.id,
          'stripe',
          account.userId,
          account.plan,
          null,
          null,
          sub.id,
          (a) => endSubscription(a, status)
        )
      }
      return 'ignored'
    },

    async razorpayWebhook(rawBody, signature, eventId) {
      if (!config.RAZORPAY_WEBHOOK_SECRET) throw new BillingError('Razorpay is not configured', 503)
      const expected = createHmac('sha256', config.RAZORPAY_WEBHOOK_SECRET)
        .update(rawBody)
        .digest('hex')
      const given = Buffer.from(signature ?? '', 'utf8')
      if (
        given.length !== expected.length ||
        !timingSafeEqual(given, Buffer.from(expected, 'utf8'))
      ) {
        throw new BillingError('Invalid Razorpay signature', 400)
      }
      const event = JSON.parse(rawBody.toString('utf8')) as {
        event: string
        payload: Record<string, { entity: Record<string, unknown> } | undefined>
      }
      const id =
        eventId ?? `${event.event}:${createHmac('sha256', 'id').update(rawBody).digest('hex')}`

      if (event.event === 'payment_link.paid') {
        const link = event.payload['payment_link']?.entity ?? {}
        const notes = (link['notes'] ?? {}) as Record<string, string>
        if (notes['product'] !== 'credits' || !notes['userId']) return 'ignored'
        const quantity = Number(notes['quantity'] ?? 1)
        return applyOnce(
          id,
          'razorpay',
          notes['userId'],
          'credits',
          Number(link['amount_paid'] ?? link['amount'] ?? 0),
          'INR',
          String(link['id'] ?? ''),
          (a) => addCredits(a, quantity)
        )
      }
      if (event.event.startsWith('subscription.')) {
        const sub = event.payload['subscription']?.entity ?? {}
        const notes = (sub['notes'] ?? {}) as Record<string, string>
        const subId = String(sub['id'] ?? '')
        const userId =
          notes['userId'] ?? (await store.findAccount('razorpaySubscriptionId', subId))?.userId
        const product = notes['product'] === 'yearly' ? 'yearly' : 'monthly'
        if (!userId) return 'ignored'
        if (event.event === 'subscription.activated' || event.event === 'subscription.charged') {
          const end = Number(sub['current_end'] ?? 0)
          const periodEnd = end
            ? new Date(end * 1000)
            : new Date(now().getTime() + (product === 'monthly' ? MONTH_MS : YEAR_MS))
          return applyOnce(id, 'razorpay', userId, product, null, 'INR', subId, (a) => ({
            ...renewPeriod(a, product, periodEnd),
            razorpaySubscriptionId: subId
          }))
        }
        if (
          ['subscription.cancelled', 'subscription.completed', 'subscription.halted'].includes(
            event.event
          )
        ) {
          return applyOnce(id, 'razorpay', userId, product, null, null, subId, (a) =>
            endSubscription(a, event.event === 'subscription.halted' ? 'past_due' : 'canceled')
          )
        }
      }
      return 'ignored'
    }
  }
}
