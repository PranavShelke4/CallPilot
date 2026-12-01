/**
 * What kind of question was asked (the prompt states it, and its rules differ per type).
 * Heuristic and instant: coding / system design first (the coding detector), then HR, then
 * behavioral, then technical; anything else is general.
 */
import { detectCodingKind } from './coding'

export const QUESTION_TYPES = [
  'behavioral',
  'technical',
  'coding',
  'system-design',
  'hr',
  'general'
] as const
export type QuestionType = (typeof QUESTION_TYPES)[number]

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  behavioral: 'behavioral',
  technical: 'technical',
  coding: 'coding',
  'system-design': 'system design',
  hr: 'salary / notice period / HR',
  general: 'general'
}

const HR =
  /\b(salary|salaries|compensation|ctc|pay range|expected pay|package|notice period|serving notice|joining date|start date|when can you (start|join)|relocat\w*|visa|sponsorship|benefits|equity|stock options|bonus|remote|hybrid|work from home|why (are you|did you) (leave|leaving|quit)|current (ctc|salary|package)|counter ?offer|other offers?)\b/i

const BEHAVIORAL =
  /\b(tell me about a time|describe a (time|situation)|give (me )?an example (of|when)|share an example|walk me through a (time|situation)|how did you (handle|deal with|resolve|manage)|have you ever|a time when|conflict|disagree(ment|d)?|failure|failed|mistake|proudest|biggest (achievement|challenge)|difficult (situation|stakeholder|colleague|decision)|under pressure|tight deadline|led a team|took ownership|went (above|beyond))\b/i

const TECHNICAL =
  /\b(api|apis|database|sql|nosql|index(es|ing)?|cach(e|ing)|kafka|queue|latency|throughput|scal(e|ing|ability)|microservices?|monolith|kubernetes|docker|container|thread|concurren\w*|memory|garbage collection|algorithm|complexity|big[- ]o|http|rest|graphql|grpc|tcp|dns|cloud|aws|gcp|azure|react|node|python|java|golang|typescript|rust|consisten\w*|replica\w*|shard\w*|deploy\w*|ci\/cd|pipeline|test(s|ing)?|security|auth\w*|encrypt\w*|observability|monitoring|architecture|design pattern|framework|data model|schema|etl|machine learning|model training)\b/i

export function questionType(question: string): QuestionType {
  const q = question.trim()
  if (!q) return 'general'
  const coding = detectCodingKind(q)
  if (coding === 'coding') return 'coding'
  if (coding === 'system-design') return 'system-design'
  if (HR.test(q)) return 'hr'
  if (BEHAVIORAL.test(q)) return 'behavioral'
  if (TECHNICAL.test(q)) return 'technical'
  return 'general'
}
