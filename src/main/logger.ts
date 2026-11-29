import { join } from 'node:path'
import { app } from 'electron'
import log from 'electron-log/main'
import type { LogFunctions } from 'electron-log'

export const LOG_LEVELS = ['error', 'warn', 'info', 'verbose', 'debug', 'silly'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024

/** %APPDATA%/CallPilot/logs on Windows (~/Library/Application Support/CallPilot/logs on macOS). */
export function logDirectory(): string {
  return join(app.getPath('userData'), 'logs')
}

function isLogLevel(value: string | undefined): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value ?? '')
}

/**
 * Level comes from CALLPILOT_LOG_LEVEL when it holds a valid level.
 * Otherwise: `debug` in development, `info` in packaged builds.
 */
function resolveLevel(): LogLevel {
  const fromEnv = process.env['CALLPILOT_LOG_LEVEL']
  if (isLogLevel(fromEnv)) return fromEnv
  return app.isPackaged ? 'info' : 'debug'
}

/** Call once, first thing in the main process, before anything logs. */
export function initLogger(): void {
  const level = resolveLevel()

  log.transports.file.resolvePathFn = () => join(logDirectory(), 'main.log')
  log.transports.file.level = level
  log.transports.file.maxSize = MAX_LOG_FILE_BYTES // rotates to main.old.log
  log.transports.console.level = app.isPackaged ? false : level

  log.errorHandler.startCatching({ showDialog: false })

  log.info(`Logger ready: level=${level} file=${log.transports.file.getFile().path}`)
}

/** Logger tagged with a scope, e.g. `[ipc]`, so log lines show where they came from. */
export function createLogger(scope: string): LogFunctions {
  return log.scope(scope)
}

export const logger = log
