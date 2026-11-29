/**
 * Pins the app's data folder. Imported FIRST by index.ts: ES module imports run in order,
 * so this must run before any module that touches settings, keys or other stores.
 *
 * All app data (settings, window state, shortcuts, keys, logs) lives in
 * %APPDATA%/CallPilot. Development builds can redirect it with CALLPILOT_USER_DATA so
 * automated checks never read or write the real data.
 */
import { join } from 'node:path'
import { app } from 'electron'
import { APP_NAME } from '@shared/constants'

const override = app.isPackaged ? undefined : process.env['CALLPILOT_USER_DATA']
app.setPath('userData', override || join(app.getPath('appData'), APP_NAME))
