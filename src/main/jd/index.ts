/**
 * Job descriptions (wizard step 3): import a job page from a URL as readable text, and let the
 * AI pick out must-haves, nice-to-haves, responsibilities, seniority and keywords.
 */
import { Readability } from '@mozilla/readability'
import { JSDOM, VirtualConsole } from 'jsdom'
import { net } from 'electron'
import { z } from 'zod'
import { EMPTY_JD, type JdAnalysis } from '@shared/wizard'
import { tidyText } from '../documents/parse'
import { completeLlm } from '../llm'

/** A normal desktop browser, so job sites serve the full page. */
export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const MAX_PAGE_BYTES = 5 * 1024 * 1024
export const MAX_JD_CHARS = 50_000

/** The readable text of an HTML page (title + main content, no navigation or scripts). */
export function htmlToReadableText(html: string, url: string): { title: string; text: string } {
  // Scripts never run; page errors and CSS warnings are ignored.
  const dom = new JSDOM(html, { url, virtualConsole: new VirtualConsole() })
  const article = new Readability(dom.window.document).parse()
  const title = (article?.title ?? dom.window.document.title ?? '').trim()
  let text = tidyText(article?.textContent ?? '')
  if (text.length < 200) {
    // Readability found no "article": fall back to the body's text without boilerplate tags.
    const doc = dom.window.document
    doc
      .querySelectorAll('script, style, noscript, nav, header, footer, svg')
      .forEach((n) => n.remove())
    text = tidyText(doc.body?.textContent ?? '')
  }
  dom.window.close()
  return { title, text: text.slice(0, MAX_JD_CHARS) }
}

/** Fetches a job page and returns its readable text. */
export async function importJobPage(rawUrl: string): Promise<{ title: string; text: string }> {
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    throw new Error('That is not a valid web address')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Only http and https pages can be imported')
  }
  const response = await net.fetch(url.toString(), {
    headers: {
      'user-agent': BROWSER_USER_AGENT,
      accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9'
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000)
  })
  if (!response.ok) throw new Error(`The page answered ${response.status}`)
  const type = response.headers.get('content-type') ?? ''
  if (!/html|text\/plain/i.test(type)) throw new Error('That address is not a web page')
  const body = await response.arrayBuffer()
  if (body.byteLength > MAX_PAGE_BYTES) throw new Error('The page is too large')
  const html = new TextDecoder().decode(body)
  if (/text\/plain/i.test(type))
    return { title: url.hostname, text: tidyText(html).slice(0, MAX_JD_CHARS) }
  const result = htmlToReadableText(html, response.url || url.toString())
  if (result.text.length < 100) {
    throw new Error(
      'No job description found on that page (it may need a login or load with JavaScript). Paste the text instead.'
    )
  }
  return result
}

// --- analysis ----------------------------------------------------------------------------

export const JD_SYSTEM = `You read a job description and return what matters for the interview as JSON. Use only what the text says.

Reply with only a JSON object, no other text:
{
  "mustHave": ["required skills and experience, short phrases"],
  "niceToHave": ["preferred / bonus qualifications"],
  "responsibilities": ["what the person will do, short phrases"],
  "seniority": "e.g. Junior, Mid, Senior, Staff, Principal, Manager; empty if unclear",
  "keywords": ["technologies, domain terms and buzzwords worth using in answers"]
}
Keep each list to at most 12 items, most important first.`

const list = z
  .array(z.unknown())
  .catch([])
  .transform((xs) =>
    [
      ...new Map(
        xs
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.trim())
          .filter(Boolean)
          .map((x) => [x.toLowerCase(), x] as const)
      ).values()
    ].slice(0, 20)
  )

const jdSchema = z.object({
  mustHave: list,
  niceToHave: list,
  responsibilities: list,
  seniority: z
    .string()
    .catch('')
    .transform((s) => s.trim()),
  keywords: list
})

/** Reads the model's reply (tolerates code fences, extra text and missing fields). */
export function parseJdReply(reply: string): JdAnalysis {
  const match = /\{[\s\S]*\}/.exec(reply)
  if (!match) throw new Error('The AI reply had no JSON')
  let raw: unknown
  try {
    raw = JSON.parse(match[0])
  } catch {
    throw new Error('The AI reply was not valid JSON')
  }
  return { ...EMPTY_JD, ...jdSchema.parse(raw) }
}

export async function analyzeJobDescription(text: string): Promise<JdAnalysis> {
  const clipped = text.slice(0, 24_000)
  const reply = await completeLlm({
    system: JD_SYSTEM,
    messages: [{ role: 'user', content: `Job description:\n"""\n${clipped}\n"""` }],
    maxTokens: 1500,
    timeoutMs: 60_000
  })
  return parseJdReply(reply)
}
