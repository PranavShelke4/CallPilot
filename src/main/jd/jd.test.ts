import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ net: { fetch: vi.fn() } }))
vi.mock('../llm', () => ({ completeLlm: vi.fn() }))
const { htmlToReadableText, parseJdReply } = await import('./index')

const PAGE = `<!doctype html><html><head><title>Senior Backend Engineer | Stripe</title>
<script>window.tracking = true</script></head><body>
<nav><a href="/">Home</a> <a href="/jobs">Jobs</a></nav>
<main><article>
<h1>Senior Backend Engineer</h1>
<p>We are looking for a senior backend engineer to build the systems that move money for
millions of businesses. You will design APIs, scale our ledger and mentor other engineers.</p>
<h2>What you'll do</h2>
<ul><li>Design and run highly available payment services</li><li>Own the billing ledger</li></ul>
<h2>Requirements</h2>
<ul><li>6+ years building distributed systems</li><li>Experience with Go or Java</li>
<li>Strong SQL and PostgreSQL skills</li></ul>
<p>Nice to have: Kafka, experience in fintech or payments compliance.</p>
</article></main>
<footer>© Stripe · Privacy · Cookies</footer></body></html>`

describe('htmlToReadableText', () => {
  it('keeps the job description and drops navigation, scripts and footer', () => {
    const { title, text } = htmlToReadableText(PAGE, 'https://stripe.com/jobs/123')
    expect(title).toContain('Senior Backend Engineer')
    expect(text).toContain('6+ years building distributed systems')
    expect(text).toContain('Own the billing ledger')
    expect(text).not.toContain('window.tracking')
    expect(text).not.toContain('Cookies')
  })

  it('falls back to the page text when there is no article', () => {
    const { text } = htmlToReadableText(
      '<html><body><div>Backend role. Go, Kafka. Remote.</div><script>x()</script></body></html>',
      'https://example.com'
    )
    expect(text).toContain('Backend role. Go, Kafka. Remote.')
    expect(text).not.toContain('x()')
  })
})

describe('parseJdReply', () => {
  it('reads the analysis, dedupes and fills missing lists', () => {
    const jd = parseJdReply(
      'Sure:\n```json\n{"mustHave": ["Go", "go", "PostgreSQL", 7], "seniority": " Senior ", "keywords": ["payments"]}\n```'
    )
    expect(jd).toEqual({
      mustHave: ['go', 'PostgreSQL'],
      niceToHave: [],
      responsibilities: [],
      seniority: 'Senior',
      keywords: ['payments']
    })
  })

  it('rejects replies without JSON', () => {
    expect(() => parseJdReply('I cannot do that')).toThrow(/no JSON/)
  })
})
