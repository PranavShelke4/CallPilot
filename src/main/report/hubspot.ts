/**
 * HubSpot sync for sales sessions (Session Report): a note with the recap on the contact and/or
 * deal, and a task per action item. Uses a private-app token (Settings > API keys; scopes
 * crm.objects.contacts.read, crm.objects.contacts.write and crm.objects.deals.read). The token
 * stays in the main process.
 */
import { actionItemText, type HubSpotSyncInfo, type SessionReport } from '@shared/report'

export const HUBSPOT_API = 'https://api.hubapi.com'

/** HubSpot-defined association types (v3). */
export const ASSOCIATION = {
  noteToContact: 202,
  noteToDeal: 214,
  taskToContact: 204,
  taskToDeal: 216
} as const

/** Tasks without a date are due this many days after the sync. */
export const DEFAULT_TASK_DAYS = 3

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

export interface HubSpotTarget {
  /** Contact email to look up ('' = none). */
  email: string
  /** Deal record id ('' = none). */
  dealId: string
}

export interface SyncInput {
  title: string
  /** ISO time the session started (the note's timestamp). */
  startedAt: string
  report: SessionReport
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** An error message for the target, or null when it's fine. */
export function targetProblem(target: HubSpotTarget): string | null {
  const email = target.email.trim()
  const deal = target.dealId.trim()
  if (!email && !deal) return 'Enter the contact’s email or the deal ID.'
  if (email && !EMAIL_RE.test(email)) return 'That email doesn’t look right.'
  if (deal && !/^\d{1,20}$/.test(deal)) return 'A deal ID is a number (from the deal’s URL).'
  return null
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The note body (HubSpot notes are HTML): recap, questions, next step and action items. */
export function noteHtml(input: SyncInput): string {
  const r = input.report
  const list = (items: string[]) =>
    `<ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`
  const parts = [`<p><strong>${escapeHtml(input.title)}</strong> (CallPilot call recap)</p>`]
  if (r.summary.length) parts.push('<p><strong>Summary</strong></p>', list(r.summary))
  if (r.keyQuestions.length)
    parts.push('<p><strong>Their questions</strong></p>', list(r.keyQuestions))
  if (r.nextStep)
    parts.push(`<p><strong>Proposed next step:</strong> ${escapeHtml(r.nextStep)}</p>`)
  if (r.actionItems.length)
    parts.push('<p><strong>Action items</strong></p>', list(r.actionItems.map(actionItemText)))
  return parts.join('')
}

/** Due time for a task: the item's date at 09:00 UTC, else DEFAULT_TASK_DAYS from now. */
export function taskDue(due: string, now: Date): string {
  if (due) return new Date(`${due}T09:00:00Z`).toISOString()
  return new Date(now.getTime() + DEFAULT_TASK_DAYS * 86_400_000).toISOString()
}

export class HubSpotError extends Error {}

function describe(status: number, body: string): string {
  if (status === 401) return 'HubSpot rejected the token. Check it in Settings > API keys.'
  if (status === 403)
    return 'The HubSpot private app is missing a scope (crm.objects.contacts.read and .write, crm.objects.deals.read).'
  if (status === 404) return 'HubSpot couldn’t find that record.'
  if (status === 429) return 'HubSpot is rate-limiting requests. Try again in a minute.'
  let message = ''
  try {
    message = String((JSON.parse(body) as { message?: unknown }).message ?? '')
  } catch {
    // not JSON
  }
  return `HubSpot error ${status}${message ? `: ${message.slice(0, 200)}` : ''}`
}

export class HubSpotClient {
  constructor(
    private readonly token: string,
    private readonly fetch: Fetch
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetch(`${HUBSPOT_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json'
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000)
    })
    const text = await res.text()
    if (!res.ok) throw new HubSpotError(describe(res.status, text))
    return (text ? JSON.parse(text) : {}) as T
  }

  /** The contact's id for an email, or throws when there's none. */
  async contactId(email: string): Promise<string> {
    const found = await this.call<{ results?: { id: string }[] }>(
      'POST',
      '/crm/v3/objects/contacts/search',
      {
        filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: email }] }],
        properties: ['email'],
        limit: 1
      }
    )
    const id = found.results?.[0]?.id
    if (!id) throw new HubSpotError(`No HubSpot contact has the email ${email}.`)
    return id
  }

  /** Checks the deal exists (a clear error before anything is created). */
  async checkDeal(dealId: string): Promise<void> {
    await this.call('GET', `/crm/v3/objects/deals/${encodeURIComponent(dealId)}`)
  }

  async create(
    object: 'notes' | 'tasks',
    properties: Record<string, string>,
    to: { id: string; type: number }[]
  ): Promise<string> {
    const created = await this.call<{ id: string }>('POST', `/crm/v3/objects/${object}`, {
      properties,
      associations: to.map((t) => ({
        to: { id: t.id },
        types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: t.type }]
      }))
    })
    return String(created.id)
  }
}

/** Creates the note and the tasks; returns what was made. */
export async function syncToHubSpot(
  client: HubSpotClient,
  target: HubSpotTarget,
  input: SyncInput,
  now = new Date()
): Promise<HubSpotSyncInfo> {
  const problem = targetProblem(target)
  if (problem) throw new HubSpotError(problem)
  const email = target.email.trim()
  const dealId = target.dealId.trim()
  const contactId = email ? await client.contactId(email) : ''
  if (dealId) await client.checkDeal(dealId)

  const noteTo = [
    ...(contactId ? [{ id: contactId, type: ASSOCIATION.noteToContact }] : []),
    ...(dealId ? [{ id: dealId, type: ASSOCIATION.noteToDeal }] : [])
  ]
  const started = new Date(input.startedAt)
  const noteId = await client.create(
    'notes',
    {
      hs_timestamp: (Number.isFinite(started.getTime()) ? started : now).toISOString(),
      hs_note_body: noteHtml(input)
    },
    noteTo
  )
  const taskTo = [
    ...(contactId ? [{ id: contactId, type: ASSOCIATION.taskToContact }] : []),
    ...(dealId ? [{ id: dealId, type: ASSOCIATION.taskToDeal }] : [])
  ]
  const taskIds: string[] = []
  for (const item of input.report.actionItems) {
    const owner = item.owner && !/^(me|i|us|we)$/i.test(item.owner) ? ` (${item.owner})` : ''
    taskIds.push(
      await client.create(
        'tasks',
        {
          hs_task_subject: `${item.task}${owner}`.slice(0, 250),
          hs_task_body: `From the call "${input.title}" (CallPilot).${item.dueText ? ` Due: ${item.dueText}.` : ''}`,
          hs_task_status: 'NOT_STARTED',
          hs_task_priority: 'MEDIUM',
          hs_task_type: 'TODO',
          hs_timestamp: taskDue(item.due, now)
        },
        taskTo
      )
    )
  }
  return { syncedAt: now.toISOString(), contactId, dealId, noteId, taskIds }
}
