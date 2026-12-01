/**
 * What kind of question was asked: the classifier (src/main/assist/classifier.ts) labels it,
 * and the answer prompt states it (its rules differ per type).
 *
 * The spec's nine types, plus `other` for questions that fit none of them (a prospect asking
 * about pricing, a colleague asking for an opinion). Heuristic and instant here; the
 * classifier's stage 2 (an LLM) labels the uncertain ones with the same names.
 */
import { detectCodingKind } from './coding'

export const QUESTION_TYPES = [
  'intro',
  'behavioral',
  'technical',
  'coding',
  'system_design',
  'hr_salary',
  'company',
  'smalltalk',
  'clarification',
  'other'
] as const
export type QuestionType = (typeof QUESTION_TYPES)[number]

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  intro: 'introduction',
  behavioral: 'behavioral',
  technical: 'technical',
  coding: 'coding',
  system_design: 'system design',
  hr_salary: 'salary / notice period / HR',
  company: 'about the company',
  smalltalk: 'small talk',
  clarification: 'clarification',
  other: 'general'
}

export function isQuestionType(value: unknown): value is QuestionType {
  return typeof value === 'string' && (QUESTION_TYPES as readonly string[]).includes(value)
}

const CLARIFICATION =
  /\b((can|could|would) you (please )?(repeat|say that again|clarify|rephrase|explain what you mean)|what do you mean|what did you mean|did you (mean|say)|come again|pardon( me)?|sorry,? (what|i missed)|one more time|i didn't (catch|get) that|matlab|samjha nahi|phir se bolo|dobara bolo)\b/i

const INTRO =
  /\b(tell (me|us) (a (bit|little) )?about yourself|introduce yourself|(walk|take) (me|us) through your (background|resume|cv|career|profile|journey)|tell (me|us) (a (bit|little) )?about your (background|journey|career so far)|telling (me|us) about yourself|give (me|us) a (quick |brief )?(intro|introduction|overview of yourself)|apne baare mein|apna (introduction|intro|parichay)|khud ke baare mein)\b/i

const COMPANY =
  /\b(why (do you want to |would you )?(join|work (for|at|with|here))|why (us|this company|our company|this role|this position|this team)|what do you know about (us|our (company|product|team)|the company)|what interests you about (us|our|this (role|company|position|team))|why do you want this (job|role|position)|what attracted you to (us|this))\b/i

const HR =
  /\b(salary|salaries|compensation|ctc|pay range|expected pay|package|notice period|serving notice|joining date|start date|when can you (start|join)|relocat\w*|visa|sponsorship|benefits|equity|stock options|bonus|remote|hybrid|work from home|why (are you|did you) (leave|leaving|quit)|current (ctc|salary|package)|counter ?offer|other offers?|kitna (expect|chahiye)|expected ctc)\b/i

const BEHAVIORAL =
  /\b(tell me about a time|describe a (time|situation)|give (me )?an example (of|when)|share an example|walk me through a (time|situation)|how did you (handle|deal with|resolve|manage)|have you ever|a time when|conflict|disagree(ment|d)?|failure|failed|mistake|proudest|biggest (achievement|challenge|weakness|strength)|weakness(es)?|strength(s)?|difficult (situation|stakeholder|colleague|decision|customer)|under pressure|tight deadline|led a team|took ownership|went (above|beyond))\b/i

const TECHNICAL =
  /\b(api|apis|database|sql|nosql|index(es|ing)?|cach(e|ing)|kafka|queue|latency|throughput|scal(e|ing|ability)|microservices?|monolith|kubernetes|docker|container|thread|concurren\w*|memory|garbage collection|algorithm|complexity|big[- ]o|http|rest|graphql|grpc|tcp|dns|cloud|aws|gcp|azure|react|node|python|java|golang|typescript|rust|consisten\w*|replica\w*|shard\w*|deploy\w*|ci\/cd|pipeline|test(s|ing)?|security|auth\w*|encrypt\w*|observability|monitoring|architecture|design pattern|framework|data model|schema|etl|machine learning|model training|load balanc\w*|cdn|websockets?|event[- ]driven|idempoten\w*|transaction\w*|deadlock|race condition|postgres\w*|mysql|mongo\w*|redis|elasticsearch|errors?|exceptions?|stack ?trace|bugs?|debug\w*)\b/i

/** Refers to something on screen (shared code, a diagram, an error): a screenshot helps. */
const NEEDS_SCREEN =
  /\b(on (the|my|your) screen|(this|that|the) (code|snippet|diagram|slide|query|error|stack trace|output|chart|graph|function|line|page|whiteboard)|what (you|we) (see|can see)|look at (this|that|the)|(shared|sharing) (my|the) screen|in the (editor|doc|document|notebook|ide)|line \d+|(this|that) (here|one)|screen (par|pe) (dekho|dekhiye))\b/i

/** Small talk is decided by the classifier (it knows the full greeting list). */
export function questionType(question: string): QuestionType {
  const q = question.trim()
  if (!q) return 'other'
  if (CLARIFICATION.test(q)) return 'clarification'
  const coding = detectCodingKind(q)
  if (coding === 'system-design') return 'system_design'
  if (coding === 'coding') return 'coding'
  if (HR.test(q)) return 'hr_salary'
  if (INTRO.test(q)) return 'intro'
  if (COMPANY.test(q)) return 'company'
  if (BEHAVIORAL.test(q)) return 'behavioral'
  if (TECHNICAL.test(q)) return 'technical'
  return 'other'
}

export function needsScreen(question: string): boolean {
  return NEEDS_SCREEN.test(question)
}
