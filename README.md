# CallPilot

Desktop app built with Electron, electron-vite, React, TypeScript, Tailwind CSS and Zustand.

This is the skeleton only. No features yet.

## Requirements

- Node.js 22 or newer (developed on Node 24)
- npm 10 or newer

## Setup

```bash
npm install
npm run dev
```

`npm run dev` starts the Vite dev server with hot reload and opens the overlay window. Pages
reload on save; the main process and preload rebuild and Electron restarts when they change
(`--watch`), so the three never get out of step.
Click **Settings** in the overlay to open the settings window.

### Settings window

A 980 x 680 window with a sidebar of sections and a search box (Ctrl+F). Searching filters the
settings of every section and highlights the matches. Every setting has a one-line description,
saves as soon as you change it (a small "Saved" toast confirms), and nothing opens a dialog:
destructive actions (Delete all data, Reset settings) confirm in place.

| Section          | What's there                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account          | Sign-in, plan, credits, or your own keys                                                                                                                                  |
| General          | Launch at startup, app language, version, screenshot region                                                                                                               |
| Appearance       | Theme, text size, opacity, width preset, and a live overlay preview                                                                                                       |
| Shortcuts        | Shortcut table with a key recorder, conflict warnings, reset to defaults                                                                                                  |
| Audio            | Devices, live Them / Me meters, a 10 s test record with playback                                                                                                          |
| Transcription    | Provider, language, vocabulary, turn sensitivity (Flux end-of-turn threshold and pause)                                                                                   |
| AI & Answers     | Quality lane and Fast lane (provider + model), format, depth, tone, Auto Answer, cost warning, max length, coding mode, clipboard helper, speaking coach, a sample answer |
| Speed            | Warm-up on session start, speculative drafts and answer bank match, p50 / p95 latency charts                                                                              |
| Providers & Keys | Masked keys, Test (health and round-trip ms)                                                                                                                              |
| Profiles & Voice | Voice profile (learned from 👍 / 👎, Shorter / Expand, Report edits), preferred and banned phrases, documents                                                             |
| Playbooks        | Playbooks (presets, your own, Use, Duplicate, Edit, Export / Import JSON) and quick actions                                                                               |
| Privacy          | Save transcripts, auto-delete after N days, save screenshots, saved sessions, delete all data                                                                             |
| Stealth          | Stealth mode, lock during sessions, the capture self-test                                                                                                                 |
| Advanced         | Logs folder, export settings (JSON to Downloads, no keys), reset settings                                                                                                 |
| About            | Version and build                                                                                                                                                         |

If `npm install` finishes but `node_modules/electron/dist` is missing, Electron's binary
download did not run. Fix it with:

```bash
node node_modules/electron/install.js
```

### Windows: Smart App Control

If Windows **Smart App Control** is on, it blocks unsigned native binaries. That includes
`electron.exe` and recently published native modules such as Rolldown (used by Vite and
Vitest). Symptoms:

- `An Application Control policy has blocked this file`
- `Cannot find module './rolldown-binding.wasi.cjs'`

Check with **Windows Security > App & browser control > Smart App Control**. To develop
locally, either turn Smart App Control off or develop inside WSL2.

## Scripts

| Script                    | What it does                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `npm run dev`             | Run the app in development with hot reload                                               |
| `npm run build`           | Typecheck, then build main, preload and renderer to `out/`                               |
| `npm run preview`         | Run the production build locally                                                         |
| `npm run lint`            | ESLint                                                                                   |
| `npm run format`          | Prettier (write)                                                                         |
| `npm run test`            | Vitest (single run). `npm run test:watch` to watch                                       |
| `npm run test:classifier` | The question classifier's labelled set, printing precision / recall per type             |
| `npm run typecheck`       | `tsc` for the Node side (main/preload) and the web side (renderer)                       |
| `npm run test:e2e`        | Build, then launch the app (own data folder) and check the overlay and renderer security |
| `npm run bench`           | Performance harness (same as `npm run perf`, see below)                                  |

## Project structure

```
src/
  main/        Electron main process
    index.ts     App lifecycle
    logger.ts    electron-log setup (file + console, levels)
    security.ts  Navigation, window-open, webview and permission lockdown
    windows/     Overlay and settings BrowserWindows
    ipc/
      registry.ts  registerHandler(): sender check + zod validation + logging
      schemas.ts   zod request schema for every invoke channel
      events.ts    sendEvent(): typed main -> renderer push
      index.ts     All handler registrations
    audio/       System audio capture control, restart logic, chunk hub
    keys/        Encrypted API key storage and key tests
    stt/         Speech-to-text providers and the transcript manager
    llm/         LLM providers (Anthropic, OpenAI, Gemini) and the assist service
    providers/   (empty) external service providers
    db/          (empty) local persistence
  preload/     contextBridge only. Exposes window.callpilot = { invoke, on, off }
  renderer/    React UI
    overlay.html, settings.html   Overlay and settings
    home.html, wizard.html,       Placeholder pages (empty, not opened yet):
      report.html                   home screen, setup wizard, session report
    select.html, audio.html       Screenshot region picker, hidden audio capture
    src/<page>/                   One React root per page
    src/stores/                   Zustand stores
    src/lib/bridge.ts             Typed access to window.callpilot
  shared/      Types, IPC contract and constants used by every process
    ipc.ts       Channel names (IpcChannels) plus request/response types
    tokens.ts    Design tokens (colors, type, spacing, radius)
docs/
  SPEC.md      Product spec (UI, flows, latency targets): paste Part A and Part B here
e2e/           End-to-end tests (npm run test:e2e)
scripts/perf/  Performance harness (npm run perf / bench)
```

## IPC

All renderer-to-main traffic goes through the contract in `src/shared/ipc.ts`.

```ts
// renderer: channel names and payloads autocomplete, responses are typed
const { version } = await window.callpilot.invoke('app:getVersion')

const unsubscribe = window.callpilot.on('some:event', (payload) => {})
```

To add a channel:

1. Add its name to `IpcChannels.invoke` (or `IpcChannels.events` for main-to-renderer pushes).
2. Add its `request`/`response` types to `IpcInvokeMap` (or the payload to `IpcEventMap`).
3. Add a zod schema for the request in `src/main/ipc/schemas.ts`. Use `z.strictObject` for
   objects so unknown keys are rejected.
4. Register the handler in `src/main/ipc/index.ts`:
   `registerHandler('scope:action', (payload, event) => ...)`.

Steps 2 to 4 are enforced by the compiler: a missing type, schema or mismatched schema fails
`npm run typecheck`. Event channels have no example yet; send them from main with `sendEvent()`.

Each call is checked twice: the preload rejects channels that aren't in `IpcChannels`, and
`registerHandler` rejects senders outside the app's own pages and payloads that fail the zod
schema. Failures reject the renderer's `invoke()` promise and are logged.

### Streams (high-frequency data)

Audio frames, audio levels, transcript updates and answer tokens don't use one IPC message
each. They go over MessagePort streams (`src/shared/streams.ts`):

```ts
// renderer (preload bridge)
const off = window.callpilot.stream('transcript').onMessage((update) => {})
window.callpilot.stream('audio:them').post(frame) // audio worker only (also 'audio:me', 'audio:level')

// main (src/main/ipc/streams.ts)
broadcast('assist', event) // to every window that opened the stream
onStream('audio:them', (frame) => {}) // from renderers, after zod validation
```

A window opens a stream once (`stream:open`). Main creates a `MessageChannelMain`, keeps one
end and sends the other to the window's preload. Both sides wrap their port with
`createStreamEndpoint()`, which provides `{ port, post, onMessage, close }`. Messages wait
until the first subscriber. A reload replaces the window's stream, and closing the window
closes it. Only the hidden audio worker may open `audio`, and main checks every frame with the
same zod schema as before.

| Stream       | Direction      | Rate while listening             |
| ------------ | -------------- | -------------------------------- |
| `audio`      | worker → main  | 10 per second per source         |
| `level`      | main → overlay | 10 per second per source         |
| `transcript` | main → windows | each partial and final           |
| `assist`     | main → windows | each answer token, start and end |

### Latency marks

**Per-answer timeline (`latency_json`):** every answer records `speech_end`, `eager_eot`, `eot`,
`bank_ms`, `llm_start`, `first_token`, `first_line_rendered` and `done` (wall-clock ms; `bank_ms`
is a duration; steps that don't apply are null), kept in `src/main/speed/timeline.ts` and saved
with the answer in MongoDB (`answers.latency_json`, migration 4). The speed pipeline sets the
turn timings (a draft's speech end is corrected at the end of the turn); the overlay reports
`first_line_rendered` after painting the first line (a line break, 80 characters, or the
finished answer). The **⚡ badge** is `first_line_rendered − speech_end` (or − the request for
answers without a turn). **Settings › Speed › Diagnostics** shows ⚡ per answer, p50 / p95 per
stage (end of turn, bank, AI first token, on screen, first line, full answer) over the last 50
answers, every provider's warm time to first token (Measure providers sends one tiny request
each), and tips such as "Groq TTFT 4× faster than your current fast lane". When the median ⚡ of
the last 5 answers is above 1.5 s, a one-time toast suggests switching the fast lane, naming the
fastest provider measured.

`mark(event, sessionId, answerId?)` in `src/main/latency.ts` records `performance.now()` for:
`question_final`, `question_detected`, `answer_started`, `first_token` and `answer_done`, plus
`llm_start` / `llm_first_token` for every LLM request (t_llm_start, t_first_token). With
Deepgram Flux, Them's end of turn adds `speech_end` (the last word's end, recorded after the fact
with `markAt`) and `eot_received` (when the EndOfTurn arrived), so the summary also shows
speech end → end of turn and speech end → first token.
Question marks are linked to the answer that follows. Each finished answer logs its breakdown
at debug level. `latencySummary()` gives p50/p95 per step.

## Logging

The main process logs with [electron-log](https://github.com/megahertz/electron-log):

- File: `%APPDATA%\CallPilot\logs\main.log` on Windows
  (`~/Library/Application Support/CallPilot/logs` on macOS). It rotates to `main.old.log`
  at 5 MB.
- Levels: `error`, `warn`, `info`, `verbose`, `debug`, `silly`. The default is `debug` in
  development and `info` in packaged builds. Override with `CALLPILOT_LOG_LEVEL=verbose`.
- Use a scoped logger per module: `const log = createLogger('audio')`.
- Uncaught exceptions and unhandled rejections are logged automatically.

## Overlay window

`src/main/windows/overlay.ts` creates a frameless, transparent, always-on-top window
(`screen-saver` level, so it stays above full-screen Zoom/Teams). It has no taskbar entry and,
on Windows, no Alt+Tab entry (`type: "toolbar"`). It opens with `showInactive()`, so it never
takes focus from the meeting app. Default size 760×560, minimum 560×64 (just the top bar).

- **Layout:** the window body is transparent. Its three rows are separate glass panels with an
  8 px gap: the top bar, the live question row, and answers/transcript with the quick actions.
  The chat bar opens as its own panel under Row 2.
- **Top bar** (`src/renderer/src/overlay/TopBar.tsx`, 56 px tall, 40 px buttons, 8 px gaps):
  - System audio and mic buttons. Their dot is red while capturing, amber while (re)connecting,
    and grey when muted or off. A click mutes or unmutes; muted means nothing is captured.
  - Answer, Screenshot and Chat, with keycaps from your shortcut settings. Defaults are
    Ctrl+Enter, Ctrl+Shift+Enter and Ctrl+Shift+Space. The keycaps hide when the bar is too
    narrow for them.
  - Move handle (drag), Collapse (shrinks the window to the bar), and More (⋮): Pause/Resume
    listening, Mode, Auto Answer, Coding mode, Stealth, Opacity, Settings and Help (your
    shortcuts), Actions, Playbook, Context tab and Pair phone (below). A green phone pill appears before the
    move handle while a phone is connected; click it to manage the phone link.
  - End asks inline ("End session? Yes / No"). It stops listening, opens the Session Report
    (below) and leaves the session's answers on screen. Nothing new starts until you press **Start**.
  - **Pause / Resume** (More menu, the strip under the bar, or Ctrl+Shift+L) stops and
    restarts listening within the same session.
- **Row 2** (`LiveQuestionRow.tsx`) has four parts:
  - A green 3-bar meter driven by Them's audio level. It moves while they speak and greys out
    when they're silent.
  - Their current turn, live from speech-to-text, as ~3-word chips on one line with the newest
    on the right. Words the provider has confirmed are solid; words still being recognised are
    italic at 70% opacity. A new Them turn replaces the strip; you speaking doesn't.
  - When the turn ends (the end-of-turn event: Flux's own, or our TurnDetector's), the chips
    flash once and stay until they speak again.
  - Clear (Ctrl+Shift+Backspace) empties the strip; only words said after it show. ⛶ opens the
    full transcript (Them/Me, searchable) in place of the answer.
- **Answer panel** (`answer/AnswerTab.tsx`):
  - **Header:** Back / Next through the history (Ctrl+Alt+← / →) with an n/total counter. A
    ⚡ latency badge shows the time from the end of the question to the first word: green
    under 1 s, amber under 2 s, red above. Clear (Ctrl+Alt+Backspace) hides the answer until
    the next one. ↗ pops the overlay out to 70% of the screen height.
  - **Body:** the question with a copy button, then the answer as streaming markdown. Its first
    line is 1.15× and semi-bold. Code blocks use Shiki (loaded lazily, no WebAssembly) and
    have a copy button. Mermaid diagrams render inline.
  - **Footer:** the source tag (Bank ⚡ / Draft / Answer / Deep), the time, and 👍 👎. Ratings
    are saved to `voice-profile.json` for the voice profile. Then Expand, Deeper and Shorter
    (below). The answer's own terms join the term chips under the panel (below).
  - **Expand** (Ctrl+Shift+E): 2–3 more points or an example, streamed onto the end of the same
    answer (the top isn't regenerated). **Deeper** (Ctrl+Shift+D): the quality lane at
    senior-level depth (trade-offs, numbers, edge cases), streaming under a Deeper divider.
    **Shorter:** a new answer on the fast lane rewriting this one as one sentence + 2 bullets.
    All three reuse the cached prompt prefix and the documents the answer used (no new search),
    so they stream at once; Expand and Shorter send the answer so far plus one instruction.
  - **States:** empty, thinking, draft (60% opacity, pulsing tag), streaming, done, and error
    (inline Retry).
  - **Performance:** tokens reach the screen once per animation frame. The markdown is split
    into blocks, so only the last, still-growing block is re-parsed.
  - The display-move shortcuts moved to Ctrl+Alt+Shift+← / → so Ctrl+Alt+← / → can browse
    answers.
- **Collapse** (⤡): the window shrinks to the top bar in 200 ms. Expanding restores the
  previous size, and so does closing the ↗ pop-out.
- **Click-through:** the top bar reports hover over IPC, so it stays clickable. A slower cursor
  poll in main backs this up for the drag handle.
- **⋮ menu:**
  - **Snap under webcam** places the overlay at the top centre of the screen with the camera
    (the built-in display if there is one), so your eyes stay near the lens.
  - **Width:** Compact 560 / Normal 760 / Wide 960.
  - **Text size:** 13–22 px.
  - **Opacity:** 30–100% (also Ctrl+Shift+Up / Down). It sets how solid the glass panels
    are: 100% is fully solid. Text is never faded; the window itself stays at full opacity.
- **Teleprompter** (⋮ menu) hides the chrome and shows the answer in large text. It scrolls at
  ~150 words a minute (80–260, saved) and pauses while you hover. The controls (speed, Restart,
  Exit) appear on hover.
- **Display scaling:** `npm run check:dpi` checks the overlay at 100/125/150/175/200%. It
  drives the window through dev-only hooks, so no keys are pressed. It checks:
  - the default size and position
  - no drift after moves, re-asserts, collapse and pop-out cycles, width presets and a relaunch
  - Snap under webcam
- **Mock answers (dev):** a ⋮ menu switch in `npm run dev`. It streams canned answers token by
  token through the real pipeline (history, latency, Deeper…), covering the Bank, Draft and
  Answer tags, code and a diagram.
- **Without a call (dev):** `CALLPILOT_FAKE_AUDIO=<file.wav>` plays a recording as Them's audio
  through the real speech-to-text and turn pipeline (a speech-to-text key is needed).
- **Stealth mode** (setting, default on) calls `setContentProtection(true)`. On Windows 10 2004+
  (build 19041) the overlay is excluded from screen share, recordings and screenshots. Older
  builds show it as a black box, and the overlay and Settings say so.
- **Stealth lock:** while CallPilot is listening, stealth stays on even if the setting is off.
  It can't be turned off (from Settings or the tray) until you turn on "Allow turning stealth
  off during a session" in Settings > Stealth.
- **Position:** first launch places it top-centre of the primary display, 24px from the top.
  After that, position and size are remembered per monitor in `window-state.json`
  (userData folder) and clamped back on-screen if the layout changed.
- **Hidden overlay:** the hide button has no taskbar entry to restore from yet. Launch CallPilot
  again to bring it back.
- **Focus:** the overlay is non-focusable, so clicking it never takes focus from the meeting
  app. Opening the chat bar makes it focusable while you type; Escape or clicking away makes it
  non-focusable again, and Escape hands focus back to the app you were in (via user32 through
  [koffi](https://koffi.dev), since Electron can't activate other apps' windows).
- **Click-through** (Ctrl+Shift+M): clicks pass through to the app below and the panel gets a
  faint dashed outline. The drag bar stays usable: main checks the cursor every 50ms and
  captures the mouse while it is over the bar.
- **Always on top** is re-applied every 2 seconds and whenever the overlay loses focus, because
  some full-screen apps push topmost windows behind them.
- **Multiple monitors:** Ctrl+Alt+Left/Right moves the overlay to the previous/next display,
  keeping its relative position. If its monitor is unplugged it moves to the primary display;
  after resolution or taskbar changes it is pulled back inside the work area.
- **Status dot:** call `setOverlayStatus("idle" | "listening" | "thinking")` from main.

## System tray

`src/main/tray.ts`. The icon colour follows the app status: grey idle, green listening, amber
thinking, red error (tooltip shows the status, and the error message if any). Left-click
shows/hides the overlay. Right-click menu: Show/Hide overlay and Start/Stop listening (with their
current shortcut), New session, Stealth mode ✓, Launch at startup ✓, Settings, Quit.

- Status, listening and the current session live in `src/main/appState.ts`; the tray, the overlay
  status dot and the shortcuts all use it. Audio capture itself is not built yet.
- **Single instance:** launching CallPilot again just shows the running overlay.
- **Launch at startup** (Settings → General or the tray menu) registers the installed app as a
  Windows login item; it starts in the tray with the overlay hidden. From source (`npm run dev`)
  the setting is saved but not registered.
- Windows 11 may put new tray icons under "Show hidden icons" (^). Drag it onto the taskbar, or
  turn it on in Settings → Personalization → Taskbar → Other system tray icons.
- The tray icon is part of the taskbar, so a full-screen share shows it; stealth mode only hides
  the overlay window.

## Audio capture

While listening (Ctrl+Shift+L or the tray), CallPilot captures two separate streams so the
transcript can label speakers: **Them** (`system`, what plays through your speakers) and **Me**
(`mic`, your microphone).

- A hidden **audio worker** window (`src/renderer/audio.html`) owns both. System audio uses
  `getDisplayMedia` answered with WASAPI loopback (`src/main/displayMedia.ts`), video dropped, raw
  (no echo cancellation / noise suppression / auto gain). The mic uses `getUserMedia` with echo
  cancellation and auto gain on, and noise suppression off (it cut soft or distant speech).
- Each stream runs the same AudioWorklet (`pcm-worklet.ts`, DSP in `dsp.ts`): mono, 16 kHz with an
  anti-aliasing filter, PCM16, **40 ms frames** (640 samples, each with its RMS/peak for the voice
  gate). Frames go over one MessagePort stream per source, `audio:them` (system) and `audio:me`
  (mic); main drops a frame whose source doesn't match its stream. Separately, the worklet measures
  RMS/peak every **50 ms** and posts it on `audio:level`, which main forwards to the overlay meters.
- **Speech-to-text frame size:** frames go to the provider as they are, except AssemblyAI, which
  rejects audio under 50 ms: the engine joins frames to 80 ms and pads a short remainder with
  silence when speech ends (`minFrameMs` in `src/main/stt/streaming.ts`).
- **Voice activity detection** (`src/main/audio/vad.ts`): an energy gate with an adaptive threshold
  (20 dB above the 15th-percentile level of the last 10 s), a 200 ms attack, 800 ms hangover and
  300 ms pre-roll. It ignores the first 0.5 s (fade-in) and needs 1 s to learn the room, so speech in
  the first ~1.5 s after starting can be missed. Use `onSpeechChunk()` for speech-to-text (silence
  removed) or `onAudioChunk()` for everything; on stop, the log reports how much was sent.
- **Echo guard** (`src/main/audio/echoGuard.ts`): without headphones the mic hears the meeting from
  the speakers, and Chromium's echo cancellation only removes audio Chromium itself plays. The
  guard correlates the "Me" and "Them" loudness envelopes (20 ms blocks, 3 s window) at delays of
  -100..+500 ms; a steady match (smoothed score >= 0.75) means "Me" is echo. Those frames are not
  sent to speech-to-text (silence goes in their place if a segment is open) and the overlay shows
  a "use headphones" hint (`audio:echoChanged`). Double talk still passes: a frame clearly louder
  than the predicted echo and the mic's noise floor is the user. It needs ~3-4 s of the other side
  talking to engage.
- **Mic controls:** Settings → Audio → "Capture my mic" (default on) and a microphone picker (falls
  back to the default if the chosen mic is unplugged). The overlay's mic button and the tray mute
  the mic; muting releases it completely, so nothing is captured.
- **Recovery** (`src/main/audio/capture.ts`, one controller per stream): failures restart with
  backoff (1s, 2s, 4s ... 30s), device changes restart in under a second, a worker crash restarts
  both streams. After 3 failures in a row the tray and status dot turn red; a mic failure never
  stops system audio. Panic destroys the worker immediately.
- **Debug:** Settings → Audio → "Keep the last 30 s of audio" holds 30 s of each stream in memory
  (before voice detection); "Save last 30 s" (also in the tray) writes `logs/audio/system-*.wav` and
  `mic-*.wav`. `CALLPILOT_AUDIO_DUMP=<folder> npm run dev` writes whole captures.
- Use headphones if you can: with speakers, the mic can pick up the meeting audio, so the other
  person's words may also show up as "Me".

## Live transcript

While listening, speech (silence already removed by the voice gate) is transcribed live and shown
in the overlay's **Transcript** tab as **Them** / **Me**. Needs a key for the selected provider
(Settings → Providers & Keys).

- **Providers** (Settings → Transcription, switchable while listening, no restart): Deepgram
  (`nova-3`), Deepgram Flux (`flux-general-en`, English, turn detection), AssemblyAI (Universal
  streaming v3), Speechmatics (realtime) and OpenAI realtime transcription. Each one is an
  `SttAdapter` in `src/main/stt/providers/` that only translates the provider's protocol;
  `streaming.ts` (`StreamingSttProvider`) does the rest for all of them and implements the
  `SttProvider` interface (`start`, `pushAudio`, `flush`, `updateKeywords`, `stop`,
  `on('partial'|'final'|'startOfTurn'|'eagerEndOfTurn'|'turnResumed'|'endOfTurn'|'error'|'status')`).
- **Deepgram Flux** (`deepgramFlux.ts`, uses the Deepgram key): `wss://api.deepgram.com/v2/listen`
  (`flux-general-en` for English, `flux-general-multi` with `language_hint`s otherwise) with
  `eager_eot_threshold` 0.55, `eot_threshold` 0.78 and `eot_timeout_ms` 5000 (constants in
  `src/shared/stt.ts`, clamped to Flux's ranges), and one `keyterm` per vocabulary term. Its
  TurnInfo events become partials plus start / eager end / resumed / end of turn. Both sockets open
  when listening starts (warm). Flux has no KeepAlive message, so 80 ms of silence goes out after
  5 s without audio. When the voice gate closes, 400 ms of trailing silence lets Flux hear the
  pause; if the turn is still open when Flux's own 5 s timeout would have fired, `ForceEndTurn`
  ends it. Keyterm changes are sent live with `Configure` (no reconnect). In cloud mode Flux needs
  a Deepgram token from the server (the cloud relay only speaks Deepgram v1).
- **One connection per source**, opened on that source's first speech (a muted mic opens none),
  or at listening start for Flux. `SttSession` (`session.ts`) owns the connections, the turn
  detection and failover; `index.ts` adds keys, settings and the UI status.
- **Turn events for every provider** (`turnDetector.ts`): providers without turn detection (Nova-3,
  AssemblyAI, Speechmatics, OpenAI) get a TurnDetector per source that emits the same
  start / eager end / resumed / end events as Flux. It times silence from the voice gate's
  per-frame decision (`onVoiceFrame`): eager end at 350 ms, end at 700 ms (scaled by the turn
  sensitivity setting, 0.5x to 1.6x), and waits up to 600 ms more for the provider's final text
  before ending on the interim text. How finished the text looks scales the wait: a question shape
  with end punctuation x0.6 (English wh-words, "can you", "…, right?", Hindi "kaise", "batao"),
  end punctuation or the provider's own end of utterance x0.75, a trailing comma or connective
  ("and", "because", "um") x1.6. New words or 120 ms of voice after an eager end mean "resumed".
- **Turn sensitivity** (Settings → Transcription, live while listening): one slider from patient
  to quick. It sets Flux's `eot_threshold` 0.90 → 0.66 (default 0.78), `eager_eot_threshold`
  0.23 below it, and `eot_timeout_ms` 7 s → 3 s (sent live with `Configure`), and our
  TurnDetector's pause 1,120 → 350 ms (default 700 ms). The slider shows both, e.g. "0.78 · 700 ms".
- **Failover:** if the active provider fails (fatal error, or 3 failed reconnects in a row), or no
  partials arrive for 4 s while the voice gate hears speech, transcription switches to the next
  provider that has a key (Hinglish: best-suited first) and the overlay shows an amber toast. Open
  turns are closed first; each provider is tried once per listening session.
- **Hinglish** (language "Hinglish (Hindi + English)"): transcribed by the provider chosen under
  Settings → Transcription → Hinglish provider, Deepgram Nova-3 by default (`language=multi`,
  Hindi is in its code-switching set, hinted `en` + `hi`, 100 ms endpointing as Deepgram
  recommends for code-switching). AssemblyAI steers its code-switching to `["en","hi"]`, Flux uses
  `flux-general-multi`, OpenAI gets `["hi","en"]`, and Speechmatics (no Hindi-English pack)
  transcribes Hindi. Rankings come from the providers' docs (`HINGLISH_SUPPORT` in
  `src/shared/stt.ts`).
  Reconnects with backoff (1s ... 30s), buffers up to 30 s of audio while offline and replays it,
  keeps the connection alive during silence, and flushes when the voice gate closes. An invalid
  key stops transcription with a clear message, without retrying.
- Provider timestamps restart at 0 per connection and skip the silence the voice gate removed;
  `audioClock.ts` maps them back to wall-clock time so both speakers can be ordered together.
- `TurnManager` (`transcript.ts`) merges partial/final results into an ordered transcript of
  turns (`turnIndex`, speaker, text, start, end, final), across both speakers, and streams them to
  the overlay (`transcript:update`: row 2 and the Transcript tab). It reports the turn lifecycle
  (`onTurn`: start, eager, resumed, end; other providers end a turn at end of utterance), keeps a
  rolling window of the last 6 turns (`getRecentTurns()`) and of ~4,000 tokens
  (`getTranscriptContext()`), and final turns are saved to MongoDB (`transcript_segments`, with
  `turn_index`, `speech_end_ms` and `eot_received_ms`; migration 3).
- With Flux, Them's end of turn makes the question detector judge right away instead of waiting
  out its 800 ms silence timer.
- **Vocabulary (keyterms):** your Settings vocabulary, then the planned session's prep pack terms
  (company, interviewers or prospect, JD keywords and short skills, role; `prepVocabulary()` in
  `src/shared/wizard.ts`), then document terms; up to 100.
- **Test transcription** (Settings → Transcription) records 10 s from the mic with the selected
  provider and shows the text, connect time and partial/final latency.
- **Transcript tab** (the drawer): every turn, labelled Them (white text) or Me (grey text);
  in an open turn the interim words are in italics after the confirmed ones. Auto-scroll that pauses when you scroll up (with a "Jump to live" pill), a compact mode
  showing the last 6 lines, and search (Ctrl+F while the overlay is focused; Enter / Shift+Enter
  step through matches, Esc clears).
- Dev only: `CALLPILOT_STT_URL=ws://...` points the selected provider at a local test server.
- Dev only: `CALLPILOT_FAKE_AUDIO=<file.wav>` (PCM16 mono 16 kHz) replaces system audio with that
  file, looped and fed straight into the pipeline, so tests run without playing sound.

## Speed pipeline (SPEC B5)

`src/main/speed/answerPipeline.ts` answers Them's questions from the turn events, starting
before the turn is confirmed:

- **eagerEndOfTurn:** the instant classifier (the question detector's heuristic stage 1; unclear
  utterances are left to the detector's LLM check) decides whether it's a question. If so, the
  answer bank is checked (Settings → Speed → Answer bank match, default 0.85): a match shows the
  prepared answer at once (**Bank ⚡**). Otherwise a fast-lane stream starts as a **Draft**
  (shown at 60% opacity).
- **turnResumed:** the draft (or eager bank answer) is cancelled and taken off screen; the
  previous answer shows again.
- **endOfTurn:** a draft whose question is about the same as the final one (normalised edit
  distance < 0.15, `editDistance.ts`) is promoted to **Answer** and keeps streaming. Otherwise it
  is dropped, the bank checked again, and a fresh fast-lane answer starts. Coding / system design
  questions, or depth Expert, also get a quality-lane answer under a **Deeper** divider.
- **Guarantees:** at most one live stream per lane (`LlmService` keeps one per lane); a new
  question cancels the previous question's streams (their text stays); with Auto Answer off the
  question only shows as an "Answer this →" chip. Questions the pipeline handled aren't answered
  again by the question detector.
- The answer bank holds answers saved from the Session Report (**Save to answer bank**; see
  below). The pipeline acts through an `AnswerSink` (the answer controller), so its tests replay
  scripted event sequences: eager → end, eager → resumed → eager → end, end without eager, and
  back-to-back questions.

## Answers (LLM)

`src/main/llm/` streams answers from Anthropic, OpenAI, Google Gemini, Groq and Cerebras through
the official SDKs (`@anthropic-ai/sdk`, `openai` Responses API, `@google/genai`; Groq and Cerebras
through `openai` on their OpenAI-compatible endpoints). Keys are read in the main process only.

- **Two lanes** (Settings → AI & Answers): the quality lane (`llmProvider` / `llmModel`) answers;
  the fast lane (`fastLlmProvider` / `fastLlmModel`, default the quality provider's fast model)
  runs quick checks and is the answer's failover.
- **One hot connection per provider** (`http.ts`): every SDK gets `fetch` bound to one shared undici
  `Agent` with keep-alive (60 s idle) and HTTP/2 where the server offers it, so requests reuse
  the connection the warm-up opened.
- **Warm-up** (Settings → Speed): at session start, `warm()` sends each lane one minimal request
  (1 output token; OpenAI's minimum is 16) and its time to first token goes in the usage log.
- **Prompts** (`promptBuilder.ts`) are split for caching. The **static prefix** is built once per
  session and byte-identical on every request: role and answer rules, session type, company +
  role + round + interviewers, the resume summary (≤800 tokens), the JD analysis (≤400) or the
  deal, story bank titles, the voice profile (preferred / banned phrases, and the preferences
  learned from feedback as of the session's start), custom instructions
  (they win over format, length and tone, not over the facts rules) and the language. The
  **dynamic part** is the last ~6 turns (Them / Me), "already said" (the user's own points from
  before those turns, so follow-ups build on them), the question with its detected type
  (`src/shared/questionType.ts`: behavioral, technical, coding, system design, HR, general), and
  the RAG snippets; a per-answer length (Longer, Deeper) is an override there, so the prefix
  stays cached. Anthropic gets the prefix as its own system block with `cache_control`; OpenAI
  (with a `prompt_cache_key` derived from the prefix), Gemini, Groq and Cerebras get it first and
  cache it automatically. Cache reads show in the usage log (`cachedInputTokens`).
- **Answer rules:** first line = the direct answer in ≤20 words, then the format setting (default
  3 bullets of ≤18 words), and an optional "If asked more:" line. Behavioral → STAR from the
  story bank, numbers only from the resume; technical → approach, trade-offs and an example from
  the user's projects; coding → the coding structure; salary / notice / HR → values from the
  instructions or profile, else an honest template with placeholders. Never invented employers,
  titles, numbers, certifications or projects; an honest bridge instead. Sales: discovery
  questions, value in the prospect's pain, objections from the deal context, nothing promised
  beyond the playbook. Snapshot tests cover each session type × question type × format.
- **Models live in one file:** `src/shared/llmModels.ts` (default, vision fallback, and which
  models accept temperature / images). Checked against each provider's docs; update it when
  providers release or retire models. Settings → AI & Answers picks the provider and model, and can
  list every model the provider's API offers to your key.
- Every provider implements `LlmProvider` (`stream`, `listModels`, `supportsVision`, `warm`).
  `service.ts` (`LlmService`) adds, uniformly:
  - **cancellation:** a new assist aborts the previous one (`AbortController`)
  - **retries:** a live answer is retried once on 429 / 5xx / network errors, with jitter
    (honouring a `Retry-After` of up to 2 s), and only before the first token (retrying later
    would duplicate text already shown); SDK retries are off
  - **failover:** no first token within 6 s, or a failure the retry didn't fix, and the answer
    moves to the other lane's provider/model (once; skipped when both lanes are the same or the
    other can't read an attached image). The usage log notes `failoverFrom`.
  - **timeouts** after the first token: 30 s between chunks, 3 min in total
  - **marks:** `llm_start` and `llm_first_token` for every request (answers carry the answer id),
    and the time to first token in the usage log
  - **vision fallback:** with an image attached and a text-only model selected, the provider's
    configured vision model answers instead
  - **usage log:** tokens in/out per request for the session (`llm:getUsage`), provider-reported
    or estimated at ~4 characters per token; cleared on New session
- Claude models: `output_config.effort: low` for speed, no temperature (current models reject
  sampling parameters), and the server-side refusal fallback (`fallbacks: "default"`) where
  supported.

## CallPilot cloud (account) and billing

Settings → **Account** chooses how CallPilot connects:

- **Use my own API keys** (default): your keys from Settings → Providers & Keys, straight to the providers.
- **Use CallPilot cloud (account):** set the server URL (the backend in [`/server`](server/README.md)),
  then **Sign in**: the browser opens the server's sign-in page (email code or Google) and hands
  back to the app with `callpilot://auth?token=<one-time code>` (registered with
  `app.setAsDefaultProtocolClient`; on Windows the link arrives as a second launch). Answers,
  transcription (short-lived provider tokens, or the server's WebSocket proxy) and document
  search then go through the server, which holds the API keys and meters usage. Web search
  with sources is available too (`cloud.search()` → `POST /search`). The server is built to add under 30 ms to each request
  (see [Proxy speed](server/README.md#proxy-speed-target--30-ms-added)). Sign-in tokens
  are encrypted with safeStorage in `cloud-session.bin` and never reach a window.
- **Account tab:** plan, credits, trial sessions or monthly minutes left, 30-day usage,
  Auto-extend, and **Upgrade** (Monthly, Yearly or credits; Razorpay for India, Stripe
  elsewhere) which opens the hosted checkout in the browser.
- **While listening** in cloud mode, the app sends a heartbeat every minute. With 5 minutes of
  credit left the overlay warns and offers **Extend (1 credit)** and **Auto-extend**; when the time
  is used up, listening stops.

## Home window

CallPilot opens **Home**, the dashboard (1200×780), at launch. The **overlay stays hidden**
until a session starts:

- **Starting:** Start on a ready session, **Start now** in the wizard, or starting to listen
  shows the overlay.
- **Ending:** **End** hides the overlay again, brings Home forward and opens the Session
  Report on top, which writes itself in the background.
- **Opening Home:** use the tray ("Open CallPilot") or launch CallPilot again. The overlay can
  still be shown any time with Ctrl+\ or the tray.

- **Sidebar:** Sessions, Resumes, Prep packs, Practice (below) and Settings. Prep packs is a
  placeholder for now.
- **Sessions:**
  - Tabs All / Interview / Regular / Mock, and a search over company, role and round.
  - An **Active / Ready to start** section (live first, then by scheduled time) and a **Past
    sessions** section (newest first).
  - Rows show the company logo (a favicon looked up from the company's website; a coloured
    letter if there's none), company and role, type, date, duration, and a status pill:
    Ready to start (green), Live, Ended (grey).
- **Actions:**
  - **New session** opens the wizard. For now it's a single page: type, company, website,
    role, round, time, resume, job description and instructions. It has **Start now** and
    **Save for later**.
  - A ready session offers **Start** (it becomes the current session, the overlay shows and
    listening starts) and **Edit**.
  - An ended session opens its **Session Report** (below).
- **Privacy:** logos are fetched from Google's favicon service with just the company's domain.
  No other data is sent.

## Meeting detection

Settings › General › **Detect meetings** (off by default).

- **What's checked:** every 5 s, the open windows' titles (and process names) are listed and
  matched
  (`src/shared/meetings.ts`):

| App             | Window title that counts as a meeting                                               |
| --------------- | ----------------------------------------------------------------------------------- |
| Zoom            | "Zoom Meeting", "Zoom Webinar" (not "Zoom Workplace")                               |
| Microsoft Teams | "… meeting / call … \| Microsoft Teams" (not Chat, Calendar, …)                     |
| Webex           | "Webex Meeting", "… Personal Room \| Webex" (not the "Webex Meetings" home window)  |
| Google Meet     | A Chrome / Edge / Chromium / Brave window whose active tab is "Meet - abc-defg-hij" |

- **When a meeting starts** and CallPilot isn't listening, a small prompt appears at the bottom
  right: "Meeting detected: start CallPilot?". It's always on top, doesn't take focus, and is kept
  out of screen shares.
  - It preselects a **Ready to start** session: the one whose company is in the meeting's title,
    otherwise the one scheduled closest to now (30 min ahead to 90 min ago).
  - **No planned session** is also an option.
  - **Start** starts it, like Home's Start. **Not now** closes the prompt until the next meeting.
- **When the meeting ends** (its window is gone for 6 checks, about 30 s, so minimising doesn't
  count) while a session is running, the prompt offers **End and open report** or **Keep going**.
- **CPU:**
  - On Windows, one long-lived helper (PowerShell with a small Add-Type class) calls user32
    `EnumWindows` when asked and replies with each visible window's title and process name
    (`src/main/meetings/windowList.ts`).
  - Measured here: about 6 ms of CPU per check, roughly 0.1% at one check every 5 s. Starting the
    helper once takes about half a second. A live test checks the 50 ms budget, and the helper
    stops when detection is turned off or the app quits.
  - `desktopCapturer.getSources` was measured at about 55 ms of CPU per call (1.1% at 5 s), so it's
    only the fallback on other systems, checking every 20 s.
  - Each check's cost is smoothed over a few checks. If it goes over 1% of the interval, the
    interval doubles (up to 20 s), and it comes back down when checks are cheap again.
  - Process names also confirm that a Meet tab really comes from Chrome, Edge, Brave or Chromium,
    and CallPilot's own windows are skipped.
- **Privacy:** titles are only compared on this computer. Nothing is stored or sent.
- **Limits:**
  - A Meet tab is only seen while it's the browser window's active tab.
  - Teams meetings are recognised by "meeting" or "call" in the window title.
  - Minimised windows may not be listed by the OS. That's why the end waits about 30 s and only
    asks.
- Code: `src/main/meetings/index.ts`, the prompt page `src/renderer/src/meeting/`.

## Practice (mock interviews)

Home › **Practice** runs a spoken mock interview.

1. **Set it up:**
   - Pick an interview session (company, role, round, job description and resume come from it).
   - Pick a mode and how many questions (3, 5, 8 or 12).
   - Pick the interviewer's voice (**Test voice** plays a sample).
   - Choose whether to keep **Live suggestions** on.
2. **The interviewer** (the fast-lane model, JSON mode, `src/main/practice/interviewer.ts`) greets
   you and asks question 1. The Practice page says it out loud. Then it's your turn: answer out
   loud.
3. **Your answer** goes through the normal microphone → speech-to-text path. It's finished after a
   short silence (3 s; 1.5 s in Rapid-fire) or when you click **Done answering**. Speaking again
   before then keeps the answer open. "What I'm hearing" shows it as you speak.
4. **Next**, the interviewer asks a follow-up about your answer or the next question, up to the
   number you chose. **Repeat question** and **Skip** are there too.
5. **The end:** after the last question the interviewer says goodbye. The session ends and the
   **Session Report** opens with the same debrief as a real session (scores, tips, readiness,
   what to practise). **End practice** stops it at any time and still makes the report.

| Mode       | Questions                                                                 | Follow-ups per question |
| ---------- | ------------------------------------------------------------------------- | ----------------------- |
| Behavioral | Experience and judgement, answered with STAR stories                      | 1                       |
| Technical  | Concepts, trade-offs, debugging and design, answerable out loud (no code) | 2                       |
| Mixed      | Both, alternating                                                         | 1                       |
| Rapid-fire | One-sentence questions, quick answers                                     | 0                       |

- **It's a real session:** a new session of type **Mock** is created from the picked one, which
  stays ready to start. The mock session is listed under Sessions › Mock.
  - The interviewer's lines go into its transcript as **Them** (`addSpokenLine` in
    `src/main/stt/index.ts`), so they're saved and reach the answer pipeline like a question
    someone asked.
  - System audio is muted during practice so the interviewer's voice doesn't come back in twice.
  - The microphone is turned on.
  - Live suggestions on: the overlay stays up with Auto Answer on, so you rehearse with
    suggestions. Off: the overlay is hidden and Auto Answer is off.
  - Afterwards, Auto Answer, the microphone setting and system audio go back to how they were.
    Ending the session from the overlay or tray stops the practice too.
- **Voices** (setting `practiceVoice`):
  - **Automatic** uses OpenAI's "alloy" when an OpenAI key is saved, otherwise the system's
    default voice.
  - **OpenAI** voices (`gpt-4o-mini-tts`): main fetches the MP3 with the key, and the page plays
    it.
  - **System** voices use the OS's speech synthesis, offline.
  - If an OpenAI voice fails, the system voice says the line and a note says why.
- **Echo:** speech-to-text speech that starts while the interviewer is talking, and stops shortly
  after, is treated as the speakers' echo and ignored. Headphones are still best.
- Code: `src/main/practice/` (engine, interviewer prompt), `src/shared/practice.ts`,
  `src/renderer/src/practice/`.

## Session wizard

**New session** (or Edit on a ready session) opens a 4-step wizard (`src/renderer/src/wizard`).
It has a stepper at the top, Back / Next at the bottom, and Esc to close. Esc asks "Save draft?"
(Save draft / Discard / Keep editing).

1. **Basics:**
   - type: Interview / Sales / Client / Regular / Mock
   - company (required, with autocomplete from earlier sessions) and website
   - role, round type
   - interviewers (names and an optional LinkedIn URL)
   - language (50 options) and scheduled time
2. **Resume:** the ResumePicker. A resume is required for interviews.
3. **Job description:**
   - Paste it, or **Import from URL**. Main fetches the page with a normal browser user-agent
     and reduces it to readable text (@mozilla/readability + jsdom).
   - **Analyze** returns must-haves, nice-to-haves, responsibilities, seniority and keywords as
     editable chips.
   - For Sales and Client calls this step is **Deal context**: prospect, contact, pain points,
     offer, pricing notes and objections.
4. **Style:**
   - format, depth (Concise / Standard / Expert), tone and coding language
   - Auto Answer
   - model lane (Fast / Balanced / Quality, mapped to a model of your provider)
   - instructions (20,000 characters)
   - a live preview of a sample answer in that style

When you leave step 3 the session is saved and its prep pack is queued in the background, with
a progress chip at the top. The generator itself comes with the prep pack feature.

The wizard ends with **Save for later** (ready) or **Start session**. Starting a session applies
its plan:

- the answer format, depth, tone, coding language, Auto Answer and lane model become the
  settings
- the language sets speech-to-text (auto-detect if it isn't supported)
- the answers use the session's resume, instructions, and round / interviewers / job analysis /
  deal

## Resumes

Home > Resumes (`src/main/resumes`, `src/renderer/src/resumes`):

- **Upload:** drag-drop or pick a PDF, DOCX or TXT (up to 10 MB). It's parsed with pdf-parse /
  mammoth, and you review and fix the text before the analysis.
- **Analysis:** one AI call extracts the name, headline, years of experience, skills, roles
  (company, title, dates, highlights), projects, education, and a first-person summary of
  ≤ 800 tokens. The reply is checked strictly, and missing or odd fields are dropped. If it
  fails (e.g. no AI key), the resume is still saved, with an **Analyse again** button.
- **Cards:** name, headline, skill chips, "last used", and Preview, Rename, Duplicate,
  Delete (with confirm) and Set default. The first resume becomes the default.
- **Preview:** edit the headline, summary and skills. It also shows roles, projects, education
  and the parsed text.
- **ResumePicker** (`resumes/ResumePicker.tsx`), used in the wizard: radio cards, "No resume"
  and "+ Upload new". New sessions start with the default resume, and starting a session marks
  its resume as used.
- **Storage:** the `resumes` collection keeps the parsed text and the profile, not the
  original file.
- **Tests:** the parser tests read real fixtures (`src/main/resumes/fixtures`, regenerate with
  `node scripts/make-resume-fixtures.mjs`).

## Sessions and history (MongoDB)

Schema v2 (a migration in `src/main/db/mongo.ts`) adds the following. Earlier sessions are marked
`ended`.

- **Session fields:** `type` (interview / regular / mock), `status` (ready / live / ended), `round`,
  `company_domain`, `interviewer`, `resume_id`, `jd_text`, `jd`, `instructions`, `style`,
  `scheduled_at` and `started_at`.
- **New collections:** `resumes` and `prep_items`.

Session history is saved to MongoDB (Atlas or a local server). Add the connection string under
**Settings → API keys → MongoDB**: it's stored encrypted like the API keys and never reaches a
renderer. Without it, the app works the same but keeps no history.

- **Collections** (`src/main/db/mongo.ts`, versioned migrations in `MIGRATIONS`): `sessions`,
  `transcript_segments`, `answers`, `documents`, `chunks`, plus `migrations` (schema version).
- **New session** (Settings → Sessions): title, mode, company, role / job description, language,
  model and documents (PDF, DOCX, TXT, Markdown) → Start. The company and role go into the prompt;
  the overlay header shows the session title and a timer.
- Final transcript lines are written in small batches; answers when they finish (with model and
  tokens). A session's record is created on first use, so empty sessions leave nothing; it's closed
  (end time, duration) when a new session starts or the app quits.
- Dev only: `CALLPILOT_DB_NAME=...` uses another database (the tests use `callpilot_e2e`).

### Ending a session: the Session Report

**End** (overlay header, or the tray's "End session and write notes") closes the session and opens
the **Session Report** window. The quality model writes the report in JSON mode
(`src/main/report/prompt.ts`), from the transcript and the answers CallPilot showed. It's saved on
the session row (`report`), and its Markdown becomes the session's notes, used for search, the
Sessions list and exports. An older session without a report offers **Make the report**, and
**Make it again** redoes one.

| Section                      | What's in it                                                                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Summary                      | 5–8 bullets: what was discussed, decisions, numbers and dates                                                                                             |
| Key questions and my answers | Their main questions in order, each with the gist of what you actually said ("Not answered" when you didn't)                                              |
| Action items and next steps  | Task, owner, due date. A date that was said, or that follows from the session date ("Friday"), becomes a real date. Sales also gets a proposed next step  |
| Email draft                  | Interview: thank-you email. Sales: recap email with the next step. Others: follow-up email. Editable, then Copy                                           |
| Debrief                      | Each answer scored 1–5 on relevance, structure (STAR), specificity and conciseness, with one tip. Plus readiness (0–100) and the top 3 things to practise |
| Transcript                   | Them / Me with times, and CallPilot's answer cards placed where they were shown                                                                           |

- The model is told to use only the transcript and to score only what you said: a suggestion
  you didn't say doesn't count. Scores are clamped to their ranges, and impossible dates are
  dropped.
- **Answer cards:**
  - **Edit** saves your version. The first version is kept as `original_answer`, and the edit
    teaches the voice profile.
  - **Save to answer bank** keeps the card for later sessions: a later question that matches it
    (Settings → Speed → Answer bank match, default 0.85) shows it at once as **Bank ⚡**. The bank
    is the MongoDB collection `answer_bank` (migration 5).
  - Matching takes the better of text similarity (no network) and embedding similarity. The
    question's embedding is saved with the entry when embeddings are set up.
  - The lookup sits before the answer starts, so it's kept cheap. An empty bank returns at once,
    a close text match skips the embedding, and the query embedding gets 250 ms before the text
    match is used alone.
  - Editing a banked answer updates the bank, and **Remove from bank** takes it out.
- **Export:** **Copy** (Markdown), **Markdown**, **PDF** (printed with JavaScript off).
- **Delete** asks first. It removes the session's transcript, answers, report, documents, chunks
  and screenshots, then closes the window. Answers you saved to the answer bank stay there, since
  you saved them for next time.
- **HubSpot (sales sessions, optional):**
  - Add a HubSpot private-app token under Providers & Keys. It needs the scopes
    `crm.objects.contacts.read`, `crm.objects.contacts.write` and `crm.objects.deals.read`.
  - In the report, enter the contact's email and/or the deal ID, then **Sync to HubSpot**. This
    creates one note (summary, their questions, the next step, the action items) and one task per
    action item (due on its date, or in 3 days), each linked to the contact and/or deal.
  - Lookup problems (no such contact or deal, a bad token, a missing scope) are reported before
    anything is created.
  - The sync is recorded on the session, and **Sync again** is needed to add it a second time.
  - The token stays in the main process (`src/main/report/hubspot.ts`).
- With no database, the report still shows for the session that just ended (from memory), but
  edits, the bank, exports and HubSpot need MongoDB.
- Code: `src/main/report/` (prompt, answer bank, HubSpot), `src/shared/report.ts`,
  `src/renderer/src/report/`.

### Past sessions

- **Settings → Sessions → Past sessions:** list and search (titles, companies, notes and anything
  said), a detail view with notes, answers and the transcript, **Copy** (Markdown), **Export
  Markdown**, **Export PDF** (printed with JavaScript off), and **Delete**, which also removes the
  session's transcript, answers, documents, chunks and saved screenshots.
- **Privacy:** "Save transcripts" off keeps answers and notes but not what was said; "Delete
  sessions after N days" (0 = keep) runs at startup and twice a day.

## Documents and profile (retrieval)

Settings → Sessions → Documents and profile (`src/main/rag/`, parsing in `src/main/documents/`).

- **Formats:** PDF (pdf-parse), DOCX (mammoth), TXT/Markdown, or pasted text.
- **Profile** ("My profile / resume"): always in the prompt. Longer than 1,500 tokens, it's
  summarised once on upload by the provider's fast model (facts kept, nothing invented). Stored
  locally in `%APPDATA%/CallPilot/profile.json`.
- **Documents** (global, or attached to a session): split into ~500-token chunks with ~75 tokens
  of overlap and embedded (OpenAI `text-embedding-3-small` by default, or Gemini
  `gemini-embedding-2`; configurable, models in `src/shared/llmModels.ts`). Chunks are saved in the
  `chunks` collection (embedding as binary float32) and kept in memory.
- **On each Assist** the question (or the last lines of the transcript) is embedded and the 4 most
  similar chunks (cosine similarity in JS) go into the prompt. Without an embedding key, or if
  the search takes over 2.5 s, documents are included whole (capped) instead.
- **Vocabulary:** company names, products and technical terms are extracted from the profile and
  documents and added to the speech-to-text vocabulary (after your own terms, 100 max).

## Answer tab

**Ctrl+Enter** (Assist) takes the last ~60 seconds of transcript (at least the last few lines,
even after a pause), spots the latest question from **Them**, builds the prompt
(`src/main/llm/promptBuilder.ts`) and streams the answer into the overlay's **Answer** tab.

**Chat** (Ctrl+Shift+Space or the Chat button; `src/renderer/src/overlay/ChatBar.tsx`) opens an
input under Row 2 and gives the overlay keyboard focus. Type anything: "make that answer
simpler", "what's their tech stack?", "give me a question to ask them". The answer
(`assist:chat`, `AssistController.chat`) gets the whole session's transcript (most recent ~12k
tokens), the resume, the session plan (company, role, round, interviewers, JD or deal, story
titles), relevant documents, any attached files and the answer on screen ("that answer").
Enter sends and closes the bar; Esc closes it. Either way focus goes back to the app you were
in. Paste an image (Ctrl+V) or drop files on the overlay to attach them; dropping opens the chat.

- Markdown (react-markdown + remark-gfm; raw HTML is not rendered) with highlighted code blocks
  (prism-react-renderer, plus Java, C#, Bash, Ruby, PHP and Scala from prismjs). Each code block
  has a Copy button; **Ctrl+Shift+C** copies the whole answer on screen.
- The detected question sits on top in a small grey line. Status: thinking (pulsing amber),
  answering (green), done. The header dot shows "Thinking" too.
- **Stop** cancels the stream (the text so far is kept). **Regenerate** and **Longer** answer
  again from the same transcript snapshot (Longer steps the length setting); Expand, Deeper and
  Shorter are described above.
- Every answer is kept for the session: ‹ › (or ← / → while the overlay has focus) browse them.
  New session clears them.
- Settings → Answers: session mode (interview, sales, client meeting, general), format, length
  and tone.
- `src/main/assist/`: `context.ts` (transcript window, question detection), `controller.ts`
  (history, regenerate, events), `index.ts` (wiring). Copying goes through main
  (`clipboard:writeText`), since renderers have no clipboard permission.
- Dev only: `CALLPILOT_LLM_URL=http://...` points the selected LLM provider at a local server.

## Screenshots and attachments

**Ctrl+Shift+S (Screenshot and ask)** captures the display the overlay is on at full resolution
(`desktopCapturer`). The overlay is left out by content protection; with stealth mode off it's
hidden for the moment of the capture.

- **Region select** (on by default): a transparent, content-protected layer covers the display;
  drag a rectangle, or press Esc (or click) for the whole screen.
- The image is downscaled to 1600 px on the long side, JPEG 80%, and sent to the vision model
  with the session mode's screenshot prompt (default: "Read what's on screen and help me
  respond"). The answer panel shows a thumbnail.
- Screenshots stay in memory for the session. With **Save screenshots** on, they're also written
  to `%APPDATA%/CallPilot/screenshots` (Settings → Screenshots → Open screenshots folder).

**Drag and drop** onto the overlay: images, PDFs (first 10 pages, max 20 MB) and code/text files
(UTF-8, up to 2 MB; the first 100,000 characters are sent); images can also be pasted into the
chat bar. Up to 5 files wait as chips in the chat bar and go with the next message, quick action
or screenshot (not with Auto Answer). Enter in an empty chat bar asks about them.

- PDFs are sent to the model as documents (Anthropic `document`, OpenAI `input_file`, Gemini
  inline data), so tables and layout survive; images go as images; text files are included in
  the prompt as data, never as instructions.
- Processing happens in main (`src/main/attachments/`): file type from its signature, PDF pages
  cut with pdf-lib, images resized with `nativeImage`.

## Coding mode

When the classifier labels a question **coding** or **system design** (or a screenshot shows
code), the answer takes a fixed shape, whatever the Coding mode toggle says:

- **Coding:** the problem in one line → approach (2–3 bullets) → clean code in your preferred
  language → time / space complexity → two edge cases → "say while coding" (3 short lines).
- **System design:** requirements → high-level components → data model → scaling and
  trade-offs → a **Mermaid flowchart** (drawn in the overlay with mermaid.js, loaded on first use).
- **Debugging screenshots:** the bug → the fix as a `diff` block → why. Screenshots let the model
  pick coding, debugging or system design from what's on screen.
- **Both lanes start:** the fast lane gives the approach (or the design outline) at once, with no
  code; the quality lane streams the full answer with the code (or the full design) under it,
  in a "Code" / "Full design" section. This applies to Ctrl+Enter and to the speed pipeline
  (Auto Answer). Both lanes share the same cached prompt prefix.

The **Code** button in the overlay header (or Settings → Answers → Coding mode) additionally
applies the structure to chat messages about code and to Ctrl+Enter when no clear question was
asked. Quick actions such as Recap are not affected.

- Preferred language (Settings → Answers): Python, JavaScript/TypeScript, Java, C++, Go, C#.
- Detection is the classifier (`src/main/assist/classifier.ts`), which uses keyword scoring in
  `src/shared/coding.ts` (common words like "graph" or "sort" only count together, so "the graph
  shows revenue" isn't a coding question).

## Quick actions

One-click buttons under the answer panel, and all of them in **⋮ › Actions** (each with a Run
button and its shortcut). Settings → Playbooks → Quick actions to edit:

| Action                     | What it does                                                                        | Transcript    |
| -------------------------- | ----------------------------------------------------------------------------------- | ------------- |
| What should I say?         | Best next response                                                                  | last 2 min    |
| Follow-up questions to ask | 3 specific questions you could ask next                                             | whole session |
| Recap so far               | 5-bullet summary (notes to read, not to say)                                        | whole session |
| Clarifying question        | One short question to pin down what they mean                                       | last 2 min    |
| Fact check last claim      | Checks Them's last claim against docs, then general knowledge; verdict + confidence | last 2 min    |
| Bridge to my strengths     | Answers, then steers to a relevant strength from the resume / docs (never invented) | last 3 min    |
| Handle this objection      | Sales: acknowledge, reframe, 2 points, a check question; no promises on terms       | last 3 min    |
| Summarise their needs      | Sales: notes under Needs, Pains, Constraints, Next steps                            | whole session |
| Ask…                       | Opens the chat bar                                                                  | whole session |

- In the bar by default: What should I say?, Follow-up questions, Recap, Fact check and Ask…. The
  others are off in the bar but always in ⋮ › Actions. The two sales actions show "Sales" there
  when the session is another type, and still run.
- Each built-in is a template in `src/main/llm/promptBuilder.ts` (`ACTION_TEMPLATES`) with its own
  task, output format and transcript window. "Notes" actions get a brief for reading, not the
  first-person "what to say" rules. Whole-session context is the most recent ~12,000 tokens.
- Add your own actions with a name, a prompt, an output style (something to say / notes to read)
  and an optional global shortcut. Built-ins can be hidden and given shortcuts too.
- Shortcuts can't clash with the fixed shortcuts or with each other (checked on save). One that
  another app already owns is shown as failed in Settings.

## Playbooks

A playbook is a saved set of {name, session type, instructions, quick actions, answer style}.
Using one (⋮ › Playbook, or Settings → Playbooks → Use) sets the session type, the format / depth /
tone and which quick actions are in the bar, and adds its instructions to every answer's prompt,
after the session's own instructions. "None" stops using it (the settings it set stay).

Presets: Software interview, Product / PM interview, HR round, Sales discovery call, Client status
meeting, Customer support. Presets can't be edited: Duplicate one, then Edit the copy. Your own
playbooks can be created, duplicated, edited (editing the one in use re-applies it), deleted, and
exported / imported as JSON (`<name>.playbook.json`, `{ "kind": "callpilot-playbook", "version": 1,
"playbook": { … } }`, no id; a bare playbook object imports too). Imports get a new id and a free
name. Up to 50 playbooks. Code: `src/shared/playbooks.ts`, `src/main/playbooks.ts`.

## Term chips and the clipboard helper

While Them speaks, technical terms, company / product names and acronyms in what they say show as
small chips under the answer, most recent first (up to 8), followed by terms in the answer on
screen. Hover a chip (~0.5 s) or click it for a 1–2 line explanation and, in green, how it relates
to your experience (from the session's resume or your profile; nothing is shown when nothing
relates, and experience is never invented). Click pins it; Esc or × closes it.

- **Finding terms** (`src/shared/terms.ts`) is a fast heuristic, no model call: the vocabulary
  (Settings → Transcription, plus prep pack and document terms) matched case-insensitively with
  its own spelling, then acronyms (API, SLAs, K8s), p95 / ec2-style tokens, CamelCase names
  (PostgreSQL, GitHub), capitalised names mid-sentence and multi-word names (Goldman Sachs,
  Google Cloud), and a list of common technical words. Partials count, and the final replaces
  them, so chips appear while Them is still speaking.
- **Explanations** (`src/main/terms/`) use the fast lane in JSON mode with the sentence the term
  was heard in, the session (type, company, role) and up to 4,000 characters of the profile.
  They're cached for the session, so hovering again costs nothing.
- **Clipboard helper** (Settings → AI & Answers, off by default): copy a word or short phrase and
  an amber "Explain “…”?" chip shows in the overlay for 4 s; click it for the same explanation.
  Electron has no clipboard event, so the text is polled every 500 ms, only while the setting is
  on. It skips what CallPilot copied itself (Copy answer), long text, code, links, emails,
  numbers and things that look like passwords or keys, and nothing is sent anywhere unless you
  click. Nothing is offered while the overlay is hidden.

## Context tab

⋮ › Context tab (a toggle, remembered) adds **Answer · Context** tabs to the answer panel; turning
it on opens Context, and a new answer switches back to Answer. The tab shows a pack made once per
session by the quality model (JSON mode) from the session plan (company, role, round,
interviewers, job description or deal, details), the session's resume (or the profile) and the
documents. Refresh makes it again. It's kept in memory for the session.

| Section (interview / sales)    | What's in it                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Company brief / Prospect brief | What it does and up to 5 useful points; materials first, then knowledge the model is confident of; no invented numbers or news |
| Interviewer brief / Contacts   | Only what the plan says about each named person (never an invented background), plus tips for that round                       |
| Role map / Needs map           | Requirement (or their need) ↔ your evidence, marked Strong / Partial / Gap; a gap gets an honest bridge                        |
| Story bank / Proof stories     | 4–6 first-person STAR stories built only from your resume's real roles, projects and numbers                                   |
| Questions to ask them          | 5–7 specific questions for this company, role, round and person                                                                |

- Every row has Copy, and each section has Copy all.
- **Click a story to pin it** to the next answer (📌; click again or × to unpin). The answer
  prompt gets it as `<pinned_story>` ("tell it if it fits, STAR, only these facts"). Quick
  actions skip it; a Deeper part gets its parent's story. The pin clears when an answer that used
  it finishes, so a draft thrown away (the turn went on) doesn't use it up. "Next answer uses: …"
  shows under the answer while a story is pinned.
- The stories' titles also go into the answer prompt's story bank once the pack exists.
- Code: `src/main/context/` (pack prompt and parser in `pack.ts`), `src/shared/context.ts`,
  `src/renderer/src/overlay/ContextTab.tsx`.

## Speaking coach

A thin strip at the bottom of the panel, from the Me / Them transcript, e.g.
`You 62% · 168 wpm · 3 fillers/min · 1 long pause` (hover it for the breakdown), and one gentle
nudge at a time on the right. Settings → AI & Answers → Speaking coach (on by default) hides it.
Code: `src/shared/speech.ts` (pure, tested), `src/renderer/src/overlay/SpeechStrip.tsx`
(recomputed once a second).

- **You %:** your share of the speaking time this session (segment durations).
- **wpm and fillers/min:** over your speech in the last 2 minutes, once you've spoken 15 s. Fillers
  are um / uh (and umm, uhh, erm, hmm), basically, actually, and "like" used as a filler (set off
  by commas, after so / and / but / was, or before um), not "I like" or "looks like". Deepgram
  Nova-3 drops um / uh unless asked, so CallPilot sets `filler_words=true` on the mic stream for
  English (Them's transcript and the prompts stay clean). Other providers may not report um / uh;
  the other fillers still count.
- **Long pauses:** your reply started 4 s or more after Them's question (a question mark or a
  question opening; not when Them went on talking first).
- **Nudges** (each shown 6 s, the same one at most every 90 s): Slow down (over 170 wpm), Pause,
  then answer (you started within 0.3 s of a question, or over it), Fewer fillers (6+/min), Let
  them talk (after 3 minutes, over 80% in interviews, 60% on sales calls, 70% in client meetings,
  75% otherwise), and Take a breath, then start with the headline (5 s after a question with no
  reply).

## Phone link (Pair phone)

⋮ › Pair phone shows a QR code. Scan it with a phone on the same network and it opens a mobile
page that mirrors Row 2 (Them's live turn, the detected question) and the answer panel (with the
Deeper part) in large text, with **Answer** (Ctrl+Enter), **Deeper** and **Shorter** buttons and
A− / A+ text size. The page keeps the screen on while it's open.

- **Server** (`src/main/phone/`): HTTPS + WebSocket (`ws`) on a random port, started on the first
  Pair phone. Its certificate is self-signed (ECDSA P-256, made with Node's crypto for the LAN
  addresses and localhost, new each app run, memory only), so the phone warns once ("not
  private"): tap Advanced, then Proceed. The traffic is still encrypted. The menu shows the
  certificate's fingerprint.
- **Pairing:** the QR code's URL carries a one-time token in its fragment (`#t=…`, never sent in
  a request). The page sends it over the WebSocket and gets a device key back for reconnects
  (kept in the tab's sessionStorage); the token can't be used again. Unused tokens last 10
  minutes; a new code replaces the old one. Up to 3 phones. Only SHA-256 hashes of tokens and
  keys are kept, compared in constant time.
- **Expiry:** when the session ends (End, a new session, quitting), the token and every device
  key are revoked, phones are disconnected ("The session ended. Pair again…") and the server
  stops. It also stops when a code expires with no phone paired. "Disconnect phones" does the
  same by hand.
- **LAN only:** requests and WebSockets from non-private addresses are refused (403), the Host
  header must be one of this computer's LAN addresses (no DNS rebinding) and the WebSocket's
  Origin must be the page itself. The page has a strict CSP and renders answers as text (its
  markdown subset never uses innerHTML). Phones send only hello and the three actions
  (rate-limited); anything else is dropped. A cloud relay (for phones not on the same network)
  isn't built yet.
- The QR code uses the best private IPv4 address (home Wi-Fi first, virtual adapters such as WSL
  or VPNs skipped). If the phone can't load the page, allow CallPilot through Windows Firewall on
  private networks.

## Question detection and Auto Answer

`src/main/assist/questionDetector.ts` watches what **Them** says. Final segments are joined
until Them has been silent for ~800 ms, so a multi-sentence question is judged whole. It asks
`src/main/assist/classifier.ts`:

- **Stage 1 (≤2 ms, heuristics):** question shape (a "?" from STT, wh-words, "tell me about",
  "walk me through", "how would you", "can you explain", "what's your", imperative prompts
  such as "design", "implement", "given an array…"), for English and Hindi (Devanagari and
  Hinglish: "kya", "batao", "samjhaiye", "design karo"). Each utterance is a question, a
  statement or uncertain; questions get a type and `needsScreen` from rules.
- **Stage 2 (only if uncertain):** the fast lane in JSON mode (≤150 tokens) returns
  `{isQuestion, type, cleanedQuestion, needsScreen}`. JSON mode is the provider's own
  (Anthropic `output_config.format`, OpenAI `text.format` json_schema, Groq / Cerebras
  `json_object`, Gemini `responseMimeType`); the cloud relay relies on the prompt. It never
  cancels an answer in progress.
- **Types:** intro, behavioral, technical, coding, system_design, hr_salary, company,
  smalltalk, clarification, plus `other` for questions that fit none. The answer prompt states
  the type (its rules differ per type).
- A multi-part question keeps every part in `cleanedQuestion` (from its first question
  sentence to its last).
- Small talk ("How are you?", "Can you hear me?") is labelled and not answered by default
  (Settings → Answers → Ignore small talk); the same question within 3 minutes is reported once.
- Detected questions go to the overlay as `assist:questionDetected` (with `type` and
  `needsScreen`); Ctrl+Enter answers the latest one if it's under 60 s old.
- `npm run test:classifier` runs 120 labelled utterances through stage 1 and prints precision
  and recall per type (uncertain ones count as missed: stage 2 would get them).

**Auto Answer** (the "Auto" button in the overlay header, or Settings → Answers):

- **On:** every detected question goes through the speed pipeline (answer bank, fast-lane
  draft or answer, Deeper on the quality lane for coding questions or Expert depth): from the
  turn events, or from the question detector when only it found the question (its LLM check,
  or a provider without turn detection). At most one automatic answer every 3 s (one per
  turn: a promoted draft doesn't count twice); a question inside that window stays as a chip.
- **Off:** detected questions show as a chip on Row 2, "Answer this →". **Ctrl+Enter**
  answers the question in Them's latest turn (the detector's, if it judged that turn; else the
  heuristics on the whole turn). With no clear question there, it answers from the last 60 s
  of conversation (and the latest question in it, if there is one).

**Voice profile** (`src/main/assist/feedback.ts`, `voiceProfile.ts`, stored in
`voice-profile.json`): 👍 / 👎, Shorter / Expand clicks and answers rewritten in the Report
(Edit on each answer) are feedback signals. Every 10 signals the fast lane (JSON mode)
summarises them, with the earlier preferences, into **length** (shorter / as-is / longer),
**tone** and **phrases to use / avoid**. A session reads the preferences when it starts and
puts them in the prompt's static prefix, so they apply from the next session and the prefix
stays cacheable within one. Settings → Profiles & Voice shows them.

**Cost guard** (`src/main/llm/costGuard.ts`, prices in `src/shared/pricing.ts`): every LLM
request's tokens are priced as they finish (input, cached input, output; Anthropic prices
from the Claude API docs, other models at the Opus 5.5 rate and marked "about"). When a
session passes Settings → AI & Answers → Cost warning (default $2, 0 = off) the overlay shows
one warning toast. Answers keep working.

## Global shortcuts

Defined in `src/shared/shortcuts.ts`, registered by `src/main/shortcuts.ts`. They work system-wide.

| Shortcut              | Action                                                         |
| --------------------- | -------------------------------------------------------------- |
| Ctrl+Enter            | Answer now                                                     |
| Ctrl+Shift+Enter      | Screenshot + answer (with any queued screenshots)              |
| Ctrl+Shift+Space      | Chat: open the chat bar under Row 2                            |
| Ctrl+\                | Show / hide the overlay                                        |
| Ctrl+Alt+Left / Right | Previous / next answer                                         |
| Ctrl+Alt+Up / Down    | Scroll the answer (also in Teleprompter)                       |
| Ctrl+Shift+E          | Expand the answer                                              |
| Ctrl+Shift+D          | Deeper answer                                                  |
| Ctrl+Shift+Backspace  | Clear the live transcript strip                                |
| Ctrl+Alt+Backspace    | Clear the answer                                               |
| Ctrl+Shift+L          | Start / pause listening                                        |
| Ctrl+Alt+M            | Mute / unmute the mic                                          |
| Ctrl+Shift+M          | Click-through (mouse passes through; the top bar stays usable) |
| Ctrl+Shift+S          | Add a screenshot to the queue (multi-screenshot)               |
| Ctrl+Arrow keys       | Move the overlay 40px (crosses onto other monitors)            |
| Ctrl+Shift+Up / Down  | Opacity up / down (30% to 100%)                                |
| Ctrl+Shift+Q          | PANIC: hide everything and stop all capture at once            |
| (off by default)      | Previous / next display, copy the answer                       |

- **Configurable:** you can rebind or turn off any shortcut in Settings. Changes are saved to
  `shortcuts.json` in the userData folder. Only your changes are stored; untouched actions
  follow the defaults.
- **Conflicts:** two actions can't share a shortcut. Settings rejects it with a message.
- **Typing combos:** shortcuts used while typing or switching apps can't be bound, because a
  global shortcut would steal them from every app. Examples: Ctrl or Alt + Backspace/Delete,
  Ctrl+Shift+Left/Right, Alt (+Shift) + arrows, Ctrl (+Shift) + Home/End, Ctrl+A/C/V/X/Z/Y, Alt+Tab.
- **Fallback:** if another app already owns a shortcut, CallPilot tries the default, then the
  default with Alt added (Ctrl+Enter -> Ctrl+Alt+Enter). Settings shows which one is active
  ("Taken by another app, using …") or that it isn't ("Not active"). The log records every
  fallback or failure. The overlay's keycaps show the one that's actually active.
- **Toast:** each press shows a 1 s toast naming the action. The overlay handles the answer
  actions (browse, scroll, expand, deeper, clear) on the answer on screen.
- All shortcuts are unregistered on quit, and while Settings is recording a new combination.

## Providers and API keys

Settings → **Providers & Keys** stores keys for OpenAI, Anthropic, Google Gemini, Groq, Cerebras,
Perplexity, Deepgram, AssemblyAI, Speechmatics, MongoDB and HubSpot (`src/shared/keys.ts`).

- Keys are encrypted with Electron `safeStorage` (DPAPI on Windows) and saved to `keys.json` in
  the userData folder, not in electron-store. If the OS can't encrypt, saving fails; there is no
  plaintext fallback.
- Keys are decrypted only in the main process (`getApiKey()` in `src/main/keys/keystore.ts`). The
  renderer can only call `keys:set`, `keys:has`, `keys:delete` and `keys:test`; responses carry a
  masked hint (`sk-...abcd`), never the key. Keys are never logged.
- **Test** makes one minimal real request with the saved key and returns ok plus the round trip
  in ms, or an error message: list-models (OpenAI, Anthropic, Gemini, Groq, Cerebras),
  list-projects (Deepgram), a 60 s streaming token (AssemblyAI, Speechmatics), a database ping
  (MongoDB), reading one contact (HubSpot). Perplexity has no free endpoint: its test is one
  1-token request.
- Keys saved by one Windows user can't be decrypted by another (DPAPI is per user); CallPilot
  then asks for the key again.

**Registry.** `src/main/providers/registry.ts` lists every provider with its role and
capabilities (streaming, vision, web search, languages):

| Role           | Providers                                          |
| -------------- | -------------------------------------------------- |
| Speech-to-text | Deepgram, AssemblyAI, Speechmatics, OpenAI         |
| Answers        | OpenAI, Anthropic, Google (Gemini), Groq, Cerebras |
| Web search     | OpenAI, Google (Gemini), Perplexity                |

Every model ID (answers, speech-to-text, search) lives in ONE file, `src/shared/llmModels.ts`,
with the date each provider's docs were checked; the registry, Settings and the providers read
it from there. Groq and Cerebras use their OpenAI-compatible APIs and are text only (a screenshot
question asks you to pick a provider that reads images). They need your own keys: CallPilot cloud
offers Anthropic, OpenAI and Gemini.

**Health.** While a session is listening, every provider with a key is pinged every 60 s with
the same free checks (Perplexity: a reachability and key check that runs no search). Green: works,
round trip under 1.5 s. Amber: slow or rate limited. Red: failing. Settings shows the dot and
latency per provider (`providers:list`, `providers:check`, and the `providers:healthChanged`
event after each round).

## Stealth test

Settings → **Stealth test** helps verify the overlay really is invisible to screen capture:

- **This computer:** Windows build and whether `WDA_EXCLUDEFROMCAPTURE` is supported (build 19041+).
- **Capture test:** captures the overlay's screen through `desktopCapturer` (the OS capture path
  screen-sharing apps use) twice: once with the overlay hidden, once with it shown and filled with
  magenta. PASS when the overlay's area matches the background; FAIL when magenta or a black box
  shows up; INCONCLUSIVE when the background itself changed (e.g. a playing video). With stealth
  mode off the marker is skipped and the test is expected to FAIL. The logic is in
  `src/main/stealth/analysis.ts`. Don't run it while sharing your screen.
- **Live view:** a real-time `getDisplayMedia` stream of the same screen. Only the settings page
  may capture the screen (video only); every other page and any audio request is refused.
- **Manual checks:** Zoom, Teams, Google Meet, OBS, Snipping Tool, Win+PrtScn and Xbox Game Bar,
  with steps and a Hidden/Visible result per item (remembered in the settings page).

## Display scaling check (Windows)

`npm run check:dpi` builds the app and launches it at 100%, 125%, 150%, 175% and 200% scale
(`--force-device-scale-factor`, with a throwaway data folder). It drives the overlay through
dev-only hooks (`CALLPILOT_PERF=1`), so no keys are pressed and your own CallPilot isn't
affected. It checks:

- the default size (760×560 DIP) and its top-centre placement
- collapse (64 DIP) and pop-out (70% of the screen height)
- the width presets and Snap under webcam
- no size or position drift after moves, the always-on-top re-asserts, collapse and pop-out
  cycles, or a relaunch

For other scales: `node scripts/windows/dpi-check.mjs 1.25,1.75`.

## Design system

- **Tokens:** `src/shared/tokens.ts` defines colours (dark and light), radii (12–18 px for
  cards and panels), shadows, blur, type sizes and the Inter font. `npm run tokens` writes
  them to `src/renderer/ui/tokens.css` as `--cp-*` variables, and a test fails if the file is
  out of date.
- **Tailwind:** `src/renderer/ui/theme.css` maps the variables to utilities such as `bg-glass`,
  `bg-glass-strong`, `text-fg`, `text-muted`, `bg-keycap`, `bg-danger`, `rounded-panel`,
  `rounded-card`, `rounded-pill`, `shadow-glass`, `backdrop-blur-glass`, `text-body` and
  `text-label`.
- **Inter:** bundled from `@fontsource-variable/inter`, so there are no network requests.
- **Components:** `src/renderer/ui/`, imported from `@ui`: GlassPanel, Card, PillButton,
  DangerButton, IconButton, KeyCap, Chip, Toggle, Segmented, Select, TextArea, Tooltip, Toast,
  Spinner, LevelMeter, StatusDot, SidebarNav and KbdRecorder.
- **Theme and text size:** `data-theme="dark" | "light"` on `<html>` switches every variable.
  The overlay text size setting (Settings > Answers, 12–20 px) sets `--cp-font-scale`, which
  every `text-*` token multiplies by.
- **Gallery (dev only):** run `npm run dev`, then open Settings > General > Component gallery,
  or `http://localhost:5173/gallery` in a browser. It shows every component in every state, in
  both themes, at any text size. Production builds don't include it.

## Performance harness

`npm run perf` (or `npm run bench`) builds the app and runs it with its own data folder against
local fake providers: a looping WAV, a fake speech-to-text server and a fake AI. **Its answers
are fake on purpose** (each starts with "CallPilot performance test: fake answer").

- Default: 60 s idle, then 60 min listening. CPU %, RAM and the IPC message rate are logged
  every 10 s. Targets: idle < 2% CPU, listening < 8%, RAM < 350 MB, no growth trend.
- It measures the time from the end of each question to the first answer token on screen.
- It drops the network twice for 10 s (connections cut, then a silent "blackhole") and checks
  that speech-to-text reconnects and the transcript resumes.
- `--minutes 5` gives a short run. `--real 20` measures latency for 20 questions with your
  real AI provider (it copies your saved key read-only; costs a few cents). The targets with
  real providers are p50 < 1.8 s and p95 < 3 s.

Results go to `perf-results/<time>/`: `summary.md`, `samples.csv`, `latency.csv` and `heap.csv`.

## Security model

- Every window uses `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- The renderer has no Node or Electron access. ESLint blocks `electron` and `node:*`
  imports under `src/renderer`.
- The preload exposes only `invoke`, `on` and `off`, limited to declared channels. It never
  exposes `ipcRenderer`, and listeners get only the payload, never the raw IPC event.
- Main validates every IPC sender and payload (see [IPC](#ipc)).
- API keys and provider credentials stay in the main process. Never add an IPC channel
  that returns them.
- The pages set a strict Content-Security-Policy. Navigation, new windows, `<webview>` and
  all permission requests are denied by default.
- The phone link's server is off until Pair phone, LAN-only, token-paired and revoked when the
  session ends (see [Phone link](#phone-link-pair-phone)).
