import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../db/mongo', () => ({ getDb: async () => null }))
vi.mock('../llm', () => ({ completeLlm: vi.fn() }))
vi.mock('../logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))

const { parseResumeFile, toResume } = await import('./index')
const { clipTokens, parseResumeReply, buildResumeMessages, MAX_RESUME_CHARS } =
  await import('./extract')

const fixture = (name: string) =>
  new Uint8Array(readFileSync(join(import.meta.dirname, 'fixtures', name)))

describe('parseResumeFile (fixtures)', () => {
  it.each([
    ['resume.pdf', 'pdf'],
    ['resume.docx', 'docx'],
    ['resume.txt', 'text']
  ])('reads %s', async (file, type) => {
    const parsed = await parseResumeFile(file, fixture(file))
    expect(parsed.type).toBe(type)
    expect(parsed.text).toContain('Priya Sharma')
    expect(parsed.text).toContain('Senior Backend Engineer')
    expect(parsed.text).toMatch(/Stripe\s*-\s*Senior Software Engineer/)
    expect(parsed.text).toContain('PostgreSQL')
    expect(parsed.text).toContain('IIT Bombay')
  })

  it('refuses other file types, empty text and huge files', async () => {
    await expect(parseResumeFile('photo.png', new Uint8Array([1, 2, 3]))).rejects.toThrow(
      /PDF, DOCX or text/
    )
    await expect(parseResumeFile('blank.txt', new TextEncoder().encode('  '))).rejects.toThrow()
    await expect(parseResumeFile('big.txt', new Uint8Array(11 * 1024 * 1024))).rejects.toThrow(
      /10 MB/
    )
  })
})

describe('parseResumeReply', () => {
  const reply = `Here you go:
\`\`\`json
{
  "name": "Priya Sharma",
  "headline": "Senior Backend Engineer",
  "yearsExperience": "7",
  "skills": ["Go", "Python", "go", 42, "PostgreSQL"],
  "roles": [
    { "company": "Stripe", "title": "Senior Software Engineer", "dates": "2021 – present",
      "highlights": ["Led the billing migration", ""] },
    { "foo": "bar" }
  ],
  "projects": ["Reconciliation service"],
  "education": ["B.Tech CS", "IIT Bombay"],
  "summary": "I'm a backend engineer with 7 years of experience."
}
\`\`\``

  it('reads fenced JSON and cleans it up', () => {
    const p = parseResumeReply(reply)
    expect(p).toMatchObject({
      name: 'Priya Sharma',
      yearsExperience: 7,
      skills: ['go', 'Python', 'PostgreSQL'],
      education: 'B.Tech CS; IIT Bombay',
      projects: ['Reconciliation service']
    })
    expect(p.roles).toEqual([
      {
        company: 'Stripe',
        title: 'Senior Software Engineer',
        dates: '2021 – present',
        highlights: ['Led the billing migration']
      }
    ])
  })

  it('fills missing fields and rejects non-JSON', () => {
    expect(parseResumeReply('{"name": "A"}')).toMatchObject({
      name: 'A',
      skills: [],
      roles: [],
      yearsExperience: null
    })
    expect(() => parseResumeReply('Sorry, I cannot help')).toThrow(/no JSON/)
  })

  it('keeps the summary within ~800 tokens', () => {
    const long = 'I built things. '.repeat(400)
    const p = parseResumeReply(JSON.stringify({ summary: long }))
    expect(p.summary.length).toBeLessThanOrEqual(3200)
    expect(clipTokens('Short.', 800)).toBe('Short.')
  })

  it('clips very long resumes in the prompt', () => {
    const msg = buildResumeMessages('x'.repeat(MAX_RESUME_CHARS + 500))[0]!.content
    expect(msg.length).toBeLessThan(MAX_RESUME_CHARS + 100)
  })
})

describe('toResume', () => {
  it('maps a stored document, with edited summary and skills winning', () => {
    const r = toResume({
      _id: 'r1',
      name: 'Main resume',
      file_name: 'cv.pdf',
      file_type: 'pdf',
      summary: 'Edited summary',
      skills: ['Go'],
      profile: { name: 'Priya', summary: 'AI summary', skills: ['Go', 'Kafka'], roles: [] },
      is_default: true,
      created_at: new Date('2026-11-01T00:00:00Z'),
      last_used_at: null,
      analysis_error: null
    })
    expect(r).toMatchObject({
      id: 'r1',
      label: 'Main resume',
      summary: 'Edited summary',
      skills: ['Go'],
      isDefault: true,
      lastUsedAt: null
    })
  })
})
