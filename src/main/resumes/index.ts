/**
 * Resumes (Home > Resumes, the wizard's ResumePicker): parse an upload, let the AI extract the
 * profile, keep it in MongoDB (`resumes`). The user reviews the parsed text before analysis
 * and can edit the summary and skills afterwards.
 */
import { randomUUID } from 'node:crypto'
import type { Document } from 'mongodb'
import {
  EMPTY_PROFILE,
  MAX_RESUME_BYTES,
  RESUME_EXTENSIONS,
  type Resume,
  type ResumePatch,
  type ResumeProfile
} from '@shared/resumes'
import { getDb } from '../db/mongo'
import { DocumentError, parseDocument, type ParsedDocument } from '../documents/parse'
import { completeLlm } from '../llm'
import { createLogger } from '../logger'
import { buildResumeMessages, parseResumeReply, RESUME_SYSTEM } from './extract'

const log = createLogger('resumes')

/** Parses an uploaded resume (PDF, DOCX or text). */
export async function parseResumeFile(name: string, bytes: Uint8Array): Promise<ParsedDocument> {
  const lower = name.toLowerCase()
  if (!RESUME_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    throw new DocumentError('Resumes can be PDF, DOCX or text files')
  }
  if (bytes.length > MAX_RESUME_BYTES) throw new DocumentError('The file is larger than 10 MB')
  const parsed = await parseDocument(name, bytes)
  if (parsed.text.length < 40) {
    throw new DocumentError(
      `No text found in ${name}. If it's a scanned PDF, export it with text (or paste the text).`
    )
  }
  return parsed
}

/** Asks the AI for the profile. */
export async function analyseResumeText(text: string): Promise<ResumeProfile> {
  const reply = await completeLlm({
    system: RESUME_SYSTEM,
    messages: buildResumeMessages(text),
    maxTokens: 3000,
    timeoutMs: 90_000
  })
  return parseResumeReply(reply)
}

async function requireDb() {
  const db = await getDb()
  if (!db)
    throw new Error(
      'Resumes are saved in MongoDB: add your connection string in Settings > API keys.'
    )
  return db.collection('resumes')
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : null)

export function toResume(row: Document): Resume {
  const p = (row['profile'] ?? {}) as Partial<ResumeProfile>
  return {
    ...EMPTY_PROFILE,
    ...p,
    id: String(row['_id']),
    label: String(row['name'] ?? p.name ?? row['file_name'] ?? 'Resume'),
    headline: String(row['headline'] ?? p.headline ?? ''),
    summary: String(row['summary'] ?? p.summary ?? ''),
    skills: Array.isArray(row['skills']) ? (row['skills'] as string[]) : (p.skills ?? []),
    fileName: String(row['file_name'] ?? ''),
    fileType: (row['file_type'] as Resume['fileType']) ?? 'text',
    parsedText: String(row['parsed_text'] ?? ''),
    isDefault: row['is_default'] === true,
    createdAt: iso(row['created_at']) ?? new Date(0).toISOString(),
    lastUsedAt: iso(row['last_used_at']),
    analysisError: typeof row['analysis_error'] === 'string' ? row['analysis_error'] : null
  }
}

export async function listResumes(): Promise<Resume[] | null> {
  const db = await getDb()
  if (!db) return null
  const rows = await db
    .collection('resumes')
    .find({})
    .sort({ is_default: -1, last_used_at: -1, created_at: -1 })
    .limit(200)
    .toArray()
  return rows.map(toResume)
}

export async function getResume(id: string): Promise<Resume | null> {
  const row = await (await requireDb()).findOne({ _id: id as never })
  return row ? toResume(row) : null
}

/**
 * Saves a reviewed resume and analyses it. If the analysis fails (no AI key, error), the
 * resume is still saved with the error, and can be analysed again.
 */
export async function createResume(file: {
  fileName: string
  fileType: Resume['fileType']
  text: string
}): Promise<Resume> {
  const col = await requireDb()
  let profile: ResumeProfile = EMPTY_PROFILE
  let analysisError: string | null = null
  try {
    profile = await analyseResumeText(file.text)
  } catch (error) {
    analysisError = error instanceof Error ? error.message : String(error)
    log.warn(`Resume analysis failed: ${analysisError}`)
  }
  const isFirst = (await col.countDocuments({}, { limit: 1 })) === 0
  const id = randomUUID()
  await col.insertOne({
    _id: id as never,
    name: profile.name || file.fileName.replace(/\.[^.]+$/, ''),
    headline: profile.headline,
    file_name: file.fileName,
    file_type: file.fileType,
    // The spec's file_path: the original file isn't kept, only its parsed text.
    file_path: null,
    parsed_text: file.text,
    summary: profile.summary,
    skills: profile.skills,
    skills_json: JSON.stringify(profile.skills),
    profile,
    analysis_error: analysisError,
    is_default: isFirst,
    created_at: new Date(),
    last_used_at: null
  })
  log.info(`Resume saved${analysisError ? ' (not analysed)' : ''}`)
  return toResume((await col.findOne({ _id: id as never }))!)
}

/** Runs the analysis again (e.g. after adding an AI key). */
export async function reanalyseResume(id: string): Promise<Resume> {
  const col = await requireDb()
  const row = await col.findOne({ _id: id as never })
  if (!row) throw new Error('That resume no longer exists')
  const profile = await analyseResumeText(String(row['parsed_text'] ?? ''))
  await col.updateOne(
    { _id: id as never },
    {
      $set: {
        headline: profile.headline,
        summary: profile.summary,
        skills: profile.skills,
        skills_json: JSON.stringify(profile.skills),
        profile,
        analysis_error: null,
        ...(row['name'] === String(row['file_name'] ?? '').replace(/\.[^.]+$/, '') && profile.name
          ? { name: profile.name }
          : {})
      }
    }
  )
  return toResume((await col.findOne({ _id: id as never }))!)
}

export async function updateResume(id: string, patch: ResumePatch): Promise<Resume> {
  const col = await requireDb()
  const set: Record<string, unknown> = {}
  if (patch.label !== undefined) set['name'] = patch.label.trim() || 'Resume'
  if (patch.headline !== undefined) set['headline'] = patch.headline.trim()
  if (patch.summary !== undefined) set['summary'] = patch.summary.trim()
  if (patch.skills !== undefined) {
    const skills = [...new Set(patch.skills.map((s) => s.trim()).filter(Boolean))].slice(0, 40)
    set['skills'] = skills
    set['skills_json'] = JSON.stringify(skills)
  }
  const result = await col.updateOne({ _id: id as never }, { $set: set })
  if (!result.matchedCount) throw new Error('That resume no longer exists')
  return toResume((await col.findOne({ _id: id as never }))!)
}

export async function duplicateResume(id: string): Promise<Resume> {
  const col = await requireDb()
  const row = await col.findOne({ _id: id as never })
  if (!row) throw new Error('That resume no longer exists')
  const copy = randomUUID()
  await col.insertOne({
    ...row,
    _id: copy as never,
    name: `${String(row['name'] ?? 'Resume')} (copy)`,
    is_default: false,
    created_at: new Date(),
    last_used_at: null
  })
  return toResume((await col.findOne({ _id: copy as never }))!)
}

export async function deleteResume(id: string): Promise<void> {
  const col = await requireDb()
  const row = await col.findOneAndDelete({ _id: id as never })
  // Deleting the default makes the most recently used one the default.
  if (row?.['is_default']) {
    const next = await col.find({}).sort({ last_used_at: -1, created_at: -1 }).limit(1).next()
    if (next) await col.updateOne({ _id: next['_id'] }, { $set: { is_default: true } })
  }
}

export async function setDefaultResume(id: string): Promise<void> {
  const col = await requireDb()
  if (!(await col.findOne({ _id: id as never }))) throw new Error('That resume no longer exists')
  await col.updateMany({ is_default: true }, { $set: { is_default: false } })
  await col.updateOne({ _id: id as never }, { $set: { is_default: true } })
}

/** A session started with this resume: it moves up in the lists. */
export async function markResumeUsed(id: string): Promise<void> {
  const db = await getDb()
  if (!db) return
  await db
    .collection('resumes')
    .updateOne({ _id: id as never }, { $set: { last_used_at: new Date() } })
}

/** A resume as profile text for the answer prompt (summary, skills, roles, education). */
export function resumeProfileText(r: Resume): string {
  const roles = r.roles
    .map(
      (x) =>
        `- ${[x.title, x.company, x.dates].filter(Boolean).join(', ')}${x.highlights.length ? `: ${x.highlights.join('; ')}` : ''}`
    )
    .join('\n')
  return (
    [
      r.name && `Name: ${r.name}`,
      r.headline && `Headline: ${r.headline}`,
      r.yearsExperience !== null && `Years of experience: ${r.yearsExperience}`,
      r.summary && `Summary (in my words):\n${r.summary}`,
      r.skills.length && `Skills: ${r.skills.join(', ')}`,
      roles && `Experience:\n${roles}`,
      r.projects.length && `Projects: ${r.projects.join('; ')}`,
      r.education && `Education: ${r.education}`
    ]
      .filter(Boolean)
      .join('\n\n') || r.parsedText.slice(0, 8000)
  )
}
