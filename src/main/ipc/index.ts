import { generateContext, getContextState, pinStory } from '../context'
import { cancelPairing, getPhoneStatus, startPairing, stopPhone } from '../phone'
import { explainTerm, getTermChips, writeClipboardText } from '../terms'
import { exportPlaybook, importPlaybook, usePlaybook } from '../playbooks'
import { app, BrowserWindow } from 'electron'
import { IpcChannels } from '@shared/ipc'
import type { Platform } from '@shared/types'
import { APP_NAME } from '@shared/constants'
import {
  getEchoState,
  getMicState,
  handleAudioChunk,
  handleAudioLevel,
  handleAudioStatus,
  saveDebugRecording,
  setMicMuted,
  getSourceStates,
  setSourceMuted
} from '../audio'
import { deleteKey, getKeyStatus, setKey, testKey } from '../keys'
import { getLlmUsage, listLlmModels } from '../llm'
import {
  getAnswerHistory,
  regenerateAnswer,
  answerRendered,
  runAssist,
  runChat,
  runQuickAction,
  rateAnswer,
  noteAnswerEdit,
  runScreenshot,
  stopAnswer
} from '../assist'
import { normalizeQuickActions, validateQuickActions } from '@shared/actions'
import { getSettings, updateSettings } from '../settings'
import {
  getBindings,
  getShortcutsState,
  resetShortcutBindings,
  setRecording,
  SHORTCUT_PLATFORM,
  updateShortcutBindings
} from '../shortcuts'
import { getStealthInfo, runCaptureTest } from '../stealth'
import { getTranscriptSnapshot, runTranscriptionTest } from '../stt'
import {
  getOverlayOpacity,
  hideOverlay,
  openHomeWindow,
  openReportWindow,
  openWizardWindow,
  openSettingsWindow,
  setOverlayCollapsed,
  setOverlayOpacity,
  setOverlayTall,
  setOverlayWidth,
  getOverlayWidth,
  snapUnderWebcam,
  setTopBarHover,
  releaseOverlayFocus,
  requestOverlayFocus
} from '../windows'
import { pageOf } from '../windows/common'
import { finishRegionSelection } from '../windows/selectionWindow'
import {
  addPendingAttachment,
  listPendingAttachments,
  removePendingAttachment
} from '../attachments'
import { openScreenshotFolder } from '../screenshot'
import {
  endSessionWithNotes,
  getAppState,
  notifyHomeChanged,
  setListening,
  startNewSession,
  startPlannedSession
} from '../appState'
import {
  createResume,
  deleteResume,
  duplicateResume,
  listResumes,
  parseResumeFile,
  reanalyseResume,
  setDefaultResume,
  updateResume
} from '../resumes'
import {
  createPlannedSession,
  getPlannedInput,
  listCompanies,
  listHomeSessions,
  updatePlannedSession
} from '../sessions/home'
import { cloud } from '../cloud'
import { saveMarkdownFile, savePdfFile } from '../sessions/export'
import { deleteSession, editAnswer, getSessionDetail, listSessions } from '../sessions/history'
import { getMeetingPrompt, respondToMeeting } from '../meetings'
import {
  endPractice,
  getPracticeState,
  practiceStep,
  startPractice,
  synthesizeSpeech
} from '../practice'
import {
  bankAnswerEdited,
  generateReport,
  getReportBundle,
  removeAnswerFromBank,
  saveAnswerToBank,
  syncReportToHubSpot
} from '../report'
import { sessionMarkdown } from '../sessions/notes'
import { getDb, getDbStatus } from '../db/mongo'
import { parseDocument, pastedDocument } from '../documents/parse'
import {
  addGlobalDocument,
  clearProfile,
  deleteDocument,
  getKnowledge,
  indexSessionDocuments,
  setProfile
} from '../rag'
import { currentSession, sessionInfo } from '../sessions'
import { registerHandler } from './registry'
import { checkProvidersNow, providersState } from '../providers'
import {
  deleteAllData,
  exportSettings,
  latencyDiagnostics,
  measureProvidersDiagnostics,
  openLogsFolder,
  recordAudioTest,
  resetSettings,
  voiceProfileSummary
} from '../settingsTools'
import { analyzeJobDescription, importJobPage } from '../jd'
import { prepStatus, startPrep } from '../prep'
import { sendEvent } from './events'
import { isMockAnswers, setMockAnswers } from '../dev/mockAnswers'
import { stealthLockError } from '@shared/stealth'
import { openGalleryWindow } from '../windows/galleryWindow'
import { AUDIO_FRAME_STREAMS, AUDIO_SOURCES } from '@shared/audio'
import { AUDIO_WORKER_STREAMS } from '@shared/streams'
import { audioChunkSchema, audioLevelSchema } from './schemas'
import { onStream, openStream, setStreamValidator } from './streams'

const { invoke: ch } = IpcChannels

/** Tells every window the resumes changed; passes `value` through. */
function resumesChanged<T>(value: T): T {
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.ResumesChanged, {})
  }
  return value
}

function currentPlatform(): Platform {
  const p = process.platform
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
}

/** Audio channels are only accepted from the hidden audio worker page. */
function fromAudioWorker(event: Electron.IpcMainInvokeEvent): void {
  if (pageOf(event.senderFrame?.url) !== 'audio') {
    throw new Error('Audio data is only accepted from the audio worker')
  }
}

export function registerIpcHandlers(): void {
  // MessagePort streams: audio frames in, transcript and answer tokens out.
  for (const source of AUDIO_SOURCES) {
    const name = AUDIO_FRAME_STREAMS[source]
    // Each frame stream carries one source only: a frame tagged otherwise is dropped.
    setStreamValidator(name, (data) => {
      const parsed = audioChunkSchema.safeParse(data)
      return parsed.success && parsed.data.source === source ? parsed.data : null
    })
    onStream(name, (chunk) => handleAudioChunk(chunk))
  }
  setStreamValidator('audio:level', (data) => {
    const parsed = audioLevelSchema.safeParse(data)
    return parsed.success ? parsed.data : null
  })
  onStream('audio:level', (level) => handleAudioLevel(level))
  registerHandler(ch.StreamOpen, ({ name }, event) => {
    const page = pageOf(event.senderFrame?.url)
    // Audio only comes from the hidden audio worker; it receives nothing else.
    if (AUDIO_WORKER_STREAMS.includes(name) !== (page === 'audio')) {
      throw new Error(`The "${name}" stream isn't available to this window`)
    }
    openStream(name, event.sender)
  })

  registerHandler(ch.AudioStatus, (status, event) => {
    fromAudioWorker(event)
    handleAudioStatus(status)
  })

  registerHandler(ch.AudioGetMicState, () => getMicState())

  registerHandler(ch.AudioSetMicMuted, ({ muted }) => setMicMuted(muted))

  registerHandler(ch.AudioGetSources, () => getSourceStates())
  registerHandler(ch.AudioGetEcho, () => getEchoState())

  registerHandler(ch.AudioSetMuted, ({ source, muted }) => setSourceMuted(source, muted))

  registerHandler(ch.AudioSaveDebugRecording, () => saveDebugRecording())

  registerHandler(ch.AppGetVersion, () => ({ version: app.getVersion() }))

  registerHandler(ch.AppGetInfo, () => ({
    name: APP_NAME,
    platform: currentPlatform(),
    packaged: app.isPackaged
  }))

  registerHandler(ch.AppQuit, () => {
    app.quit()
  })

  // Key handlers never log or return the key itself.
  registerHandler(ch.KeysSet, ({ provider, key }) => setKey(provider, key))

  registerHandler(ch.KeysHas, ({ provider }) => getKeyStatus(provider))

  registerHandler(ch.KeysDelete, ({ provider }) => deleteKey(provider))

  registerHandler(ch.KeysTest, async ({ provider }) => {
    const started = Date.now()
    const result = await testKey(provider)
    return { ...result, latencyMs: Date.now() - started }
  })

  registerHandler(ch.OverlayHide, () => {
    hideOverlay()
  })

  registerHandler(ch.OverlayRequestFocus, () => ({ focused: requestOverlayFocus() }))

  registerHandler(ch.OverlayReleaseFocus, ({ restore }) => {
    releaseOverlayFocus(restore)
  })

  registerHandler(ch.SettingsGet, () => getSettings())

  registerHandler(ch.SettingsUpdate, (patch) => {
    const locked = stealthLockError(patch, getSettings(), getAppState().listening)
    if (locked) throw new Error(locked)
    if (patch.quickActions) {
      // Built-in names/prompts always come from the code; shortcuts must not clash.
      const quickActions = normalizeQuickActions(patch.quickActions)
      const error = validateQuickActions(quickActions, getBindings(), SHORTCUT_PLATFORM)
      if (error) throw new Error(error)
      return updateSettings({ ...patch, quickActions })
    }
    return updateSettings(patch)
  })

  registerHandler(ch.ShortcutsGet, () => getShortcutsState())

  registerHandler(ch.ShortcutsUpdate, (patch) => updateShortcutBindings(patch))

  registerHandler(ch.ShortcutsReset, () => resetShortcutBindings())

  registerHandler(ch.ShortcutsSetRecording, ({ recording }, event) => {
    setRecording(recording, event.sender)
  })

  registerHandler(ch.StealthGetInfo, () => getStealthInfo())

  registerHandler(ch.StealthRunCaptureTest, () => runCaptureTest())

  registerHandler(ch.TranscriptGet, () => getTranscriptSnapshot())

  registerHandler(ch.SttRunTest, (_payload, event) => runTranscriptionTest(event.sender))

  registerHandler(ch.LlmListModels, ({ provider }) => listLlmModels(provider))

  registerHandler(ch.LlmGetUsage, () => getLlmUsage())

  registerHandler(ch.AssistRun, ({ question, source }) => ({ id: runAssist(question, source) }))

  registerHandler(ch.AssistChat, ({ message, onScreenId }) => ({
    id: runChat(message, onScreenId)
  }))

  registerHandler(ch.AssistStop, () => stopAnswer())

  registerHandler(ch.AssistRegenerate, ({ id, adjust }) => ({ id: regenerateAnswer(id, adjust) }))
  // The overlay painted an answer's first line (latency_json and the ⚡ badge).
  registerHandler(ch.AssistRendered, ({ id, at }) => answerRendered(id, at))

  registerHandler(ch.AssistGetHistory, () => getAnswerHistory())

  registerHandler(ch.AssistRunAction, ({ id }) => ({ id: runQuickAction(id) }))

  registerHandler(ch.AttachmentsAdd, ({ name, data }) => addPendingAttachment(name, data))

  registerHandler(ch.AttachmentsRemove, ({ id }) => removePendingAttachment(id))

  registerHandler(ch.AttachmentsList, () => listPendingAttachments())

  registerHandler(ch.ScreenshotSelection, ({ rect }, event) => {
    if (pageOf(event.senderFrame?.url) !== 'select') {
      throw new Error('Selections are only accepted from the region select layer')
    }
    finishRegionSelection(rect)
  })

  registerHandler(ch.ScreenshotOpenFolder, () => openScreenshotFolder())

  registerHandler(ch.SessionStart, async ({ setup, files }) => {
    const documents = []
    for (const file of files) documents.push(await parseDocument(file.name, file.data))
    const info = startNewSession(setup, documents)
    void indexSessionDocuments(currentSession())
    return info
  })

  const toDocument = async (input: {
    name: string
    data?: Uint8Array | undefined
    text?: string | undefined
  }) =>
    input.data
      ? parseDocument(input.name, input.data)
      : pastedDocument(input.name, input.text ?? '')

  registerHandler(ch.DocsList, () => getKnowledge())

  registerHandler(ch.DocsSetProfile, async (input) => setProfile(await toDocument(input)))

  registerHandler(ch.DocsClearProfile, () => clearProfile())

  registerHandler(ch.DocsAdd, async (input) => addGlobalDocument(await toDocument(input)))

  registerHandler(ch.DocsDelete, ({ id }) => deleteDocument(id))

  registerHandler(ch.SessionGet, () => sessionInfo())

  registerHandler(ch.SessionEnd, () => endSessionWithNotes())

  registerHandler(ch.CloudGetState, () => cloud.state())

  registerHandler(ch.CloudSignIn, () => cloud.signIn())

  registerHandler(ch.CloudSignOut, () => {
    cloud.signOut()
    return cloud.state()
  })

  registerHandler(ch.CloudAccount, () => cloud.account())

  registerHandler(ch.CloudCheckout, (body) => cloud.checkout(body))

  registerHandler(ch.CloudSetAutoExtend, ({ enabled }) => cloud.setAutoExtend(enabled))

  registerHandler(ch.CloudExtend, () => cloud.extend())

  registerHandler(ch.HistoryList, ({ query }) => listSessions(query))

  registerHandler(ch.HistoryDetail, ({ id }) => getSessionDetail(id))

  registerHandler(ch.PlaybooksUse, ({ id }) => usePlaybook(id))

  registerHandler(ch.PlaybooksExport, ({ id }) => exportPlaybook(id))

  registerHandler(ch.PlaybooksImport, () => importPlaybook())
  registerHandler(ch.TermsGet, () => ({ chips: getTermChips() }))
  registerHandler(ch.PhoneStatus, () => getPhoneStatus())
  registerHandler(ch.ContextGet, () => getContextState())
  registerHandler(ch.ContextGenerate, ({ force }) => generateContext(force ?? false))
  registerHandler(ch.ContextPinStory, ({ id }) => pinStory(id))
  registerHandler(ch.ReportGet, ({ id }) => getReportBundle(id))
  registerHandler(ch.PracticeGet, () => getPracticeState())
  registerHandler(ch.MeetingPrompt, () => getMeetingPrompt())
  registerHandler(ch.MeetingRespond, ({ action, sessionId }) => respondToMeeting(action, sessionId))
  registerHandler(ch.PracticeStart, (input) => startPractice(input))
  registerHandler(ch.PracticeStep, ({ step, id, startedAt }) =>
    practiceStep(step, id !== undefined ? { id, startedAt: startedAt ?? Date.now() } : undefined)
  )
  registerHandler(ch.PracticeEnd, () => endPractice())
  registerHandler(ch.PracticeSpeak, ({ text, voice }) => synthesizeSpeech(text, voice))
  registerHandler(ch.ReportGenerate, ({ id }) => {
    void generateReport(id)
  })
  registerHandler(ch.ReportSaveToBank, ({ answerId }) => saveAnswerToBank(answerId))
  registerHandler(ch.ReportRemoveFromBank, ({ answerId }) => removeAnswerFromBank(answerId))
  registerHandler(ch.ReportHubSpotSync, ({ id, email, dealId, force }) =>
    syncReportToHubSpot(id, { email, dealId }, force ?? false)
  )
  registerHandler(ch.PhonePair, () => startPairing())
  registerHandler(ch.PhoneCancelPairing, () => cancelPairing())
  registerHandler(ch.PhoneDisconnect, () => stopPhone())
  registerHandler(ch.TermsExplain, ({ term, context }) => explainTerm(term, context))

  registerHandler(ch.HistoryEditAnswer, async ({ id, answer }) => {
    const { question, before } = await editAnswer(id, answer)
    noteAnswerEdit({ id, question, before, after: answer })
    await bankAnswerEdited(id, answer).catch(() => {})
  })

  registerHandler(ch.HistoryDelete, ({ id }) => deleteSession(id))

  registerHandler(ch.HistoryMarkdown, async ({ id }) => sessionMarkdown(await getSessionDetail(id)))

  registerHandler(ch.HistoryExportMarkdown, async ({ id }) => {
    const detail = await getSessionDetail(id)
    return saveMarkdownFile(detail.title, sessionMarkdown(detail))
  })

  registerHandler(ch.HistoryExportPdf, async ({ id, html }) => {
    const detail = await getSessionDetail(id)
    return savePdfFile(detail.title, html)
  })

  registerHandler(ch.DbStatus, async () => {
    await getDb() // connects (or retries) so the status is current
    return getDbStatus()
  })

  registerHandler(ch.ClipboardWriteText, ({ text }) => writeClipboardText(text))

  registerHandler(ch.WindowOpenSettings, () => {
    openSettingsWindow()
  })

  registerHandler(ch.WindowOpenGallery, () => openGalleryWindow())

  registerHandler(ch.OverlaySetCollapsed, ({ collapsed }) => setOverlayCollapsed(collapsed))

  registerHandler(ch.OverlayGetOpacity, () => getOverlayOpacity())

  registerHandler(ch.OverlaySetOpacity, ({ opacity }) => setOverlayOpacity(opacity))

  registerHandler(ch.ListeningGet, () => getAppState().listening)

  registerHandler(ch.ResumesList, () => listResumes())

  registerHandler(ch.ResumesParse, async ({ name, data }) => {
    const parsed = await parseResumeFile(name, data)
    return { fileName: parsed.name, fileType: parsed.type, text: parsed.text }
  })

  registerHandler(ch.ResumesCreate, async (file) => resumesChanged(await createResume(file)))

  registerHandler(ch.ResumesReanalyse, async ({ id }) => resumesChanged(await reanalyseResume(id)))

  registerHandler(ch.ResumesUpdate, async ({ id, patch }) =>
    resumesChanged(await updateResume(id, patch))
  )

  registerHandler(ch.ResumesDuplicate, async ({ id }) => resumesChanged(await duplicateResume(id)))

  registerHandler(ch.ResumesDelete, async ({ id }) => {
    await deleteResume(id)
    resumesChanged(undefined)
  })

  registerHandler(ch.ResumesSetDefault, async ({ id }) => {
    await setDefaultResume(id)
    resumesChanged(undefined)
  })

  registerHandler(ch.DiagnosticsLatency, () => latencyDiagnostics())
  registerHandler(ch.DiagnosticsMeasureProviders, () => measureProvidersDiagnostics())

  registerHandler(ch.VoiceProfile, () => voiceProfileSummary())

  registerHandler(ch.AudioTestRecord, ({ source, seconds }) => recordAudioTest(source, seconds))

  registerHandler(ch.PrivacyDeleteAll, async () => {
    const result = await deleteAllData()
    notifyHomeChanged()
    resumesChanged(undefined)
    return result
  })

  registerHandler(ch.SettingsExport, () => exportSettings())

  registerHandler(ch.SettingsReset, () => resetSettings())

  registerHandler(ch.AppOpenLogs, () => openLogsFolder())

  registerHandler(ch.ProvidersList, () => providersState())

  registerHandler(ch.ProvidersCheck, () => checkProvidersNow())

  registerHandler(ch.HomeCompanies, () => listCompanies())

  registerHandler(ch.JdImport, ({ url }) => importJobPage(url))

  registerHandler(ch.JdAnalyze, ({ text }) => analyzeJobDescription(text))

  registerHandler(ch.PrepStart, ({ sessionId }) => startPrep(sessionId))

  registerHandler(ch.PrepStatus, ({ sessionId }) => prepStatus(sessionId))

  registerHandler(ch.HomeSessions, () => listHomeSessions())

  registerHandler(ch.HomeCreateSession, async (input) => {
    const id = await createPlannedSession(input)
    notifyHomeChanged()
    return { id }
  })

  registerHandler(ch.HomeStartSession, async ({ id }) => {
    await startPlannedSession(id)
  })

  registerHandler(ch.HomeUpdateSession, async ({ id, input }) => {
    await updatePlannedSession(id, input)
    notifyHomeChanged()
  })

  registerHandler(ch.HomeGetSession, ({ id }) => getPlannedInput(id))

  registerHandler(ch.WindowOpenHome, () => {
    openHomeWindow()
  })

  registerHandler(ch.WindowOpenWizard, ({ sessionId }) => {
    openWizardWindow(sessionId)
  })

  registerHandler(ch.WindowOpenReport, ({ sessionId }) => {
    openReportWindow(sessionId)
  })

  registerHandler(ch.DevMockAnswers, ({ on }) => setMockAnswers(on))

  registerHandler(ch.DevMockAnswersGet, () => isMockAnswers())

  registerHandler(ch.AssistRate, ({ id, rating }) => rateAnswer(id, rating))

  registerHandler(ch.OverlaySetTall, ({ tall }) => setOverlayTall(tall))

  registerHandler(ch.OverlaySetWidth, ({ width }) => setOverlayWidth(width))

  registerHandler(ch.OverlayGetWidth, () => getOverlayWidth())

  registerHandler(ch.OverlaySnapUnderWebcam, () => snapUnderWebcam())

  registerHandler(ch.OverlayTopBarHover, ({ hover }) => setTopBarHover(hover), { quiet: true })

  registerHandler(ch.ListeningSet, ({ listening }) => {
    setListening(listening)
    return getAppState().listening
  })

  registerHandler(ch.ScreenshotCapture, async () => {
    await runScreenshot()
  })

  registerHandler(ch.WindowCloseSelf, (_payload, event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
}
