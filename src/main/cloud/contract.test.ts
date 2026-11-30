import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('cloud contract', () => {
  it('the app copy matches the server contract', () => {
    const server = readFileSync(join(__dirname, '../../../server/src/contract.ts'), 'utf8')
      .replace(/\r\n/g, '\n')
      .trimEnd()
    const app = readFileSync(join(__dirname, '../../shared/cloud.ts'), 'utf8').replace(
      /\r\n/g,
      '\n'
    )
    const shared = app.slice(0, app.indexOf('\n// --- app only')).trimEnd()
    expect(shared).toBe(server)
  })
})
