/**
 * Playbooks (src/shared/playbooks.ts): using one, and exporting / importing them as JSON files.
 * Creating, editing, duplicating and deleting are plain settings updates (`playbooks`).
 */
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { dialog } from 'electron'
import {
  allPlaybooks,
  applyPlaybook,
  findPlaybook,
  MAX_PLAYBOOKS,
  playbookFromJson,
  playbookToJson,
  uniqueName,
  type Playbook
} from '@shared/playbooks'
import { normalizeQuickActions } from '@shared/actions'
import { getSettings, updateSettings } from './settings'
import { createLogger } from './logger'

const log = createLogger('playbooks')
const MAX_FILE_BYTES = 256 * 1024

/** Uses a playbook: session type, answer style, quick-action bar, and its instructions. */
export function usePlaybook(id: string | null) {
  const settings = getSettings()
  if (id === null) return updateSettings({ activePlaybookId: null })
  const playbook = findPlaybook(settings.playbooks, id)
  if (!playbook) throw new Error('That playbook no longer exists')
  log.info(`Using playbook "${playbook.name}"`)
  return updateSettings(applyPlaybook(playbook, normalizeQuickActions(settings.quickActions)))
}

/** The instructions of the playbook in use ('' for none). */
export function activePlaybookInstructions(): string {
  const s = getSettings()
  return findPlaybook(s.playbooks, s.activePlaybookId)?.instructions.trim() ?? ''
}

function safeName(name: string): string {
  return name.replace(/[^\w\- ]+/g, '').trim() || 'playbook'
}

export async function exportPlaybook(id: string): Promise<{ saved: boolean }> {
  const playbook = findPlaybook(getSettings().playbooks, id)
  if (!playbook) throw new Error('That playbook no longer exists')
  const { canceled, filePath } = await dialog.showSaveDialog({
    defaultPath: `${safeName(playbook.name)}.playbook.json`,
    filters: [{ name: 'CallPilot playbook', extensions: ['json'] }]
  })
  if (canceled || !filePath) return { saved: false }
  writeFileSync(filePath, playbookToJson(playbook), 'utf8')
  return { saved: true }
}

/** Adds a playbook read from JSON text (a new id; a name no playbook has yet). */
export function addImportedPlaybook(text: string): Playbook {
  const settings = getSettings()
  if (settings.playbooks.length >= MAX_PLAYBOOKS) {
    throw new Error(`You can keep up to ${MAX_PLAYBOOKS} playbooks. Delete one first.`)
  }
  const fields = playbookFromJson(text)
  const playbook: Playbook = {
    ...fields,
    id: randomUUID(),
    name: uniqueName(fields.name, allPlaybooks(settings.playbooks))
  }
  updateSettings({ playbooks: [...settings.playbooks, playbook] })
  log.info(`Imported playbook "${playbook.name}"`)
  return playbook
}

/** Opens a JSON file and imports it; null when cancelled. */
export async function importPlaybook(): Promise<Playbook | null> {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'CallPilot playbook', extensions: ['json'] }]
  })
  const path = filePaths[0]
  if (canceled || !path) return null
  if (statSync(path).size > MAX_FILE_BYTES)
    throw new Error('That file is too large for a playbook.')
  return addImportedPlaybook(readFileSync(path, 'utf8'))
}
