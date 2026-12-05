import { describe, expect, it } from 'vitest'
import type { SessionReport } from '@shared/report'
import {
  ASSOCIATION,
  HubSpotClient,
  noteHtml,
  syncToHubSpot,
  targetProblem,
  taskDue,
  type Fetch
} from './hubspot'

const report: SessionReport = {
  summary: ['Wants <SSO> & audit logs'],
  keyQuestions: ['Do you support SAML?'],
  actionItems: [
    { task: 'Send the security pack', owner: 'Me', due: '2026-12-04', dueText: 'Friday' },
    { task: 'Book a call with IT', owner: 'Dana', due: '', dueText: '' }
  ],
  email: { subject: '', body: '' },
  nextStep: 'Propose a pilot',
  debrief: { answers: [], readiness: 0, practise: [] },
  model: 'm',
  generatedAt: '2026-12-01T11:00:00.000Z'
}
const input = { title: 'Acme call', startedAt: '2026-12-01T10:00:00.000Z', report }
const now = new Date('2026-12-01T12:00:00.000Z')

/** A fake HubSpot: records requests and answers from `routes`. */
function fakeFetch(routes: Record<string, (body: unknown) => [number, unknown]>) {
  const calls: { method: string; path: string; body: unknown; auth: string }[] = []
  let next = 100
  const fetch: Fetch = async (url, init) => {
    const path = url.replace('https://api.hubapi.com', '')
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    const auth = (init.headers as Record<string, string>)['Authorization'] ?? ''
    calls.push({ method: String(init.method), path, body, auth })
    const key = `${init.method} ${path}`
    const route =
      routes[key] ??
      (key.startsWith('POST /crm/v3/objects/') ? () => [201, { id: String(next++) }] : null)
    if (!route) return new Response('{"message":"nope"}', { status: 404 })
    const [status, json] = route(body)
    return new Response(JSON.stringify(json), { status })
  }
  return { fetch, calls }
}

describe('HubSpot helpers', () => {
  it('validates the target', () => {
    expect(targetProblem({ email: '', dealId: '' })).toContain('email or the deal ID')
    expect(targetProblem({ email: 'dana@', dealId: '' })).toContain('email')
    expect(targetProblem({ email: '', dealId: '12a' })).toContain('number')
    expect(targetProblem({ email: 'dana@acme.com', dealId: '123' })).toBeNull()
  })

  it('escapes the note and dates the tasks', () => {
    const html = noteHtml(input)
    expect(html).toContain('<li>Wants &lt;SSO&gt; &amp; audit logs</li>')
    expect(html).toContain('<strong>Proposed next step:</strong> Propose a pilot')
    expect(html).toContain('<li>Book a call with IT — Dana</li>')
    expect(taskDue('2026-12-04', now)).toBe('2026-12-04T09:00:00.000Z')
    expect(taskDue('', now)).toBe('2026-12-04T12:00:00.000Z')
  })
})

describe('syncToHubSpot', () => {
  it('finds the contact, checks the deal, then makes a note and a task per action item', async () => {
    const { fetch, calls } = fakeFetch({
      'POST /crm/v3/objects/contacts/search': () => [200, { results: [{ id: '501' }] }],
      'GET /crm/v3/objects/deals/77': () => [200, { id: '77' }]
    })
    const info = await syncToHubSpot(
      new HubSpotClient('pat-secret', fetch),
      { email: ' dana@acme.com ', dealId: '77' },
      input,
      now
    )
    expect(info).toEqual({
      syncedAt: now.toISOString(),
      contactId: '501',
      dealId: '77',
      noteId: '100',
      taskIds: ['101', '102']
    })
    expect(calls.every((c) => c.auth === 'Bearer pat-secret')).toBe(true)
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /crm/v3/objects/contacts/search',
      'GET /crm/v3/objects/deals/77',
      'POST /crm/v3/objects/notes',
      'POST /crm/v3/objects/tasks',
      'POST /crm/v3/objects/tasks'
    ])
    const search = calls[0]!.body as { filterGroups: { filters: { value: string }[] }[] }
    expect(search.filterGroups[0]!.filters[0]!.value).toBe('dana@acme.com')
    const note = calls[2]!.body as {
      properties: Record<string, string>
      associations: { to: { id: string }; types: { associationTypeId: number }[] }[]
    }
    expect(note.properties['hs_timestamp']).toBe('2026-12-01T10:00:00.000Z')
    expect(note.associations.map((a) => [a.to.id, a.types[0]!.associationTypeId])).toEqual([
      ['501', ASSOCIATION.noteToContact],
      ['77', ASSOCIATION.noteToDeal]
    ])
    const task = calls[4]!.body as {
      properties: Record<string, string>
      associations: { types: { associationTypeId: number }[] }[]
    }
    expect(task.properties['hs_task_subject']).toBe('Book a call with IT (Dana)')
    expect(task.properties['hs_task_status']).toBe('NOT_STARTED')
    expect(task.associations.map((a) => a.types[0]!.associationTypeId)).toEqual([
      ASSOCIATION.taskToContact,
      ASSOCIATION.taskToDeal
    ])
    expect((calls[3]!.body as { properties: Record<string, string> }).properties).toMatchObject({
      hs_task_subject: 'Send the security pack',
      hs_timestamp: '2026-12-04T09:00:00.000Z'
    })
  })

  it('deal only: no contact lookup', async () => {
    const { fetch, calls } = fakeFetch({ 'GET /crm/v3/objects/deals/9': () => [200, {}] })
    const info = await syncToHubSpot(
      new HubSpotClient('t', fetch),
      { email: '', dealId: '9' },
      input,
      now
    )
    expect(info.contactId).toBe('')
    expect(calls[0]!.path).toBe('/crm/v3/objects/deals/9')
  })

  it('clear errors before anything is created', async () => {
    const none = fakeFetch({ 'POST /crm/v3/objects/contacts/search': () => [200, { results: [] }] })
    await expect(
      syncToHubSpot(new HubSpotClient('t', none.fetch), { email: 'x@y.co', dealId: '' }, input)
    ).rejects.toThrow('No HubSpot contact has the email x@y.co')
    expect(none.calls).toHaveLength(1)

    const bad = fakeFetch({ 'POST /crm/v3/objects/contacts/search': () => [401, {}] })
    await expect(
      syncToHubSpot(new HubSpotClient('t', bad.fetch), { email: 'x@y.co', dealId: '' }, input)
    ).rejects.toThrow('rejected the token')

    const scope = fakeFetch({ 'GET /crm/v3/objects/deals/1': () => [403, {}] })
    await expect(
      syncToHubSpot(new HubSpotClient('t', scope.fetch), { email: '', dealId: '1' }, input)
    ).rejects.toThrow('missing a scope')

    await expect(
      syncToHubSpot(new HubSpotClient('t', bad.fetch), { email: '', dealId: '' }, input)
    ).rejects.toThrow('email or the deal ID')
  })
})
