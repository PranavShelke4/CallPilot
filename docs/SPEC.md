# CallPilot spec

Source of truth for the UI, flows and latency targets. Paste the build file here.

## Part A

PART A: Research summary
A1. ParakeetAI: full feature list
Area Detail
Platforms Windows and macOS desktop apps. Chrome web app (also the Linux route). Mobile web view that can run alongside the desktop app in the same session. Phone calls through Google Voice.
Session types Interview, Regular (meetings), Mock. The dashboard tabs are All / Interview / Regular / Mock. Sessions show as "Ready to start" or "Ended".
Setup Upload resume/CV and documents, write Instructions (up to 20,000 characters), choose language (50+) and AI model.
Audio System audio in the desktop app, tab audio on the web. It never joins the call as a bot.
Transcription Speechmatics streaming, boosted with terms from the resume, job description and company name.
Answers Auto Answer (detects questions) or the manual Answer button. Answer settings: Length, Format (Bullets / Script + bullets / Full script) and Tone. Models from GPT, Claude and Gemini. Image questions fall back to Gemini Flash.
Screen Screenshot, then the AI answers. Reads code shared on screen. System-design answers can end with a flowchart. Attachments: images, PDFs (20 MB, first 10 pages), code files.
Stealth Private mode is on by default and locked once an interview is live. Hidden from screen share, the taskbar and Alt+Tab. Tested in Zoom, Teams, Meet, Webex, Lark and Chime.
After the call AI notes (summary, questions, next steps) and a full transcript, which can be saved or deleted.
Extras Mock interviews, meeting auto-detect, resume maker, headshots, job board, auto-apply, and a dedicated email inbox for applications.
Pricing 10 free 10-minute sessions. Weekly, monthly and yearly plans, or credits (0.5 credits per 30 min, auto-extend). UPI in India.
A2. Cluely: full feature list
Area Detail
Live help Assist (Ctrl/Cmd+Enter). Quick actions: What should I say?, Follow-up questions, Recap, plus a chat bar ("Ask about your screen or conversation").
Context Listens to the mic and reads the screen. Custom system prompt. Playbooks (preset prompts for sales, interviews, support, school). File uploads for a knowledge base (3 files free, unlimited on Pro). People Search looks up someone's background before or during a meeting.
Notes Real-time notes, action items detected from casual speech, shareable notes, and a conversations dashboard.
Stealth No bot joins. Hidden from screen share and recordings. Movable window, Hide toggle, custom keybinds. The free tier shows on screen share; invisibility is a paid add-on.
Platforms macOS and Windows desktop, iOS app, desktop widget mode. Works alongside Zoom, Teams, Meet, Webex and Slack.
Business features CRM integrations, analytics and coaching for teams, admin dashboard, team-wide knowledge and prompts, SSO and role-based access (Enterprise).
Pricing Free (about 5 replies a day), Pro about $20/month, Pro + Undetectability about $75–150/month, Enterprise about $200/seat.
A3. What users complain about: our opportunity
Complaint (from reviews and feedback boards) Our fix
Slow answers: the transcript stays "updating" after the question ends, there's a long pause before the answer starts, and users have to say "umm" to fill 6–15 s of silence Speed engine: model-based end-of-turn detection, speculative drafts that start before the question ends, a pre-written answer bank, a fast model for the first line, warm connections, and a latency readout on screen (B5)
Having to click "start answering" breaks the flow Auto Answer is on by default and triggers on the end of the speaker's turn. Ctrl+Enter is the backup.
Answers too long; they cover everything up front instead of growing with follow-ups "Short first" format: the first line is ready to say out loud, then 3 bullets, plus a one-key Expand. Follow-up aware: the AI knows what it already said.
Answers don't match the resume or job description The setup wizard requires resume + JD + company. The prompt maps each answer to a resume fact and a JD requirement, and never invents experience.
Repetitive, generic answers An "already said" memory per session, a no-repeat rule, and a STAR structure for behavioral questions.
Answers too shallow for senior roles Depth setting (Concise / Standard / Expert) plus a Deeper key that sends the question to a stronger model.
Freezes and unresponsiveness mid-call Automatic failover between providers (speech-to-text and LLM), watchdog timers, an offline fallback, and a health dot.
Doesn't learn the user's tone and phrases Voice profile: learns from thumbs up/down and edits, and stores preferred phrases and stories.
Invisibility locked behind expensive tiers Stealth included in every plan.
A4. Extra features from other competitors (Final Round AI, LockedIn AI, Interview Coder)
Multi-screenshot queue for coding and debugging questions (capture several, then solve together)
Word helper: highlight any word and get an instant explanation
Full cycle: prep before, live help during, debrief with scores after
Live talk-time ratio, speaking pace and filler-word coaching
Mock interviews with a spoken AI interviewer
A5. Our full feature set (✱ = neither ParakeetAI nor Cluely has it)
Stealth overlay matching your screenshot (control bar, live transcript bar, answer panel with history)
Session setup wizard: company, role, resume library, JD paste or URL import, round type, interviewer, language, style
✱ Prep pack: company brief, predicted questions, pre-written answer bank, vocabulary boost
✱ Speed engine with a visible latency readout (under 1 s to first words)
Auto Answer + manual Answer, Screenshot, Chat
✱ Draft answers that start streaming while the interviewer is still finishing the question
✱ Two-speed answers: instant first line, then a Deeper answer on demand
Quick actions and custom playbooks (Interview, Sales discovery, Client meeting, Support)
Coding mode with a multi-screenshot queue and system-design diagrams
✱ Jargon chips: terms the interviewer mentions show up as tap-to-explain chips
✱ Teleprompter mode, plus "snap under webcam" so your eyes stay near the camera
✱ Phone companion: scan a QR code and answers show on your phone as a second screen
✱ Live coaching: talk ratio, pace, filler words (optional)
People and company brief panel
Notes, action items, follow-up email, ✱ answer-by-answer debrief scoring, export, CRM sync
Mock interviews with a spoken AI interviewer
Meeting auto-detect
Redesigned settings app, provider failover, privacy controls, panic key

Positioning note: ParakeetAI says it's built for conversations where AI help is allowed, and it honours employer blocklists. Leading with sales and client meetings (plus interview prep and practice) keeps you clear of payment-processor and app-store trouble.

## Part B

PART B: Product spec (the AI reads this; keep it as docs/SPEC.md)
B1. Screens
Home / Dashboard (normal window): sessions list, resume library, prep packs
Session Setup Wizard (normal window, opens from "New session")
Overlay (stealth window): the live copilot, matching the screenshot
Settings (normal window): redesigned
Session Report (normal window): notes, transcript, debrief, export
B2. Design system
Font: Inter (bundled), fallback Segoe UI Variable. Numbers: tabular-nums.
Base size: overlay text 16px (user can set 13–22px); controls 15px medium.
Overlay glass: background rgba(38,38,40,0.86) + backdrop-filter blur(24px) saturate(140%)
border 1px rgba(255,255,255,0.08); radius 18px; shadow 0 12px 40px rgba(0,0,0,0.35)
Inner button: background rgba(255,255,255,0.07); hover 0.12; active 0.16; radius 12px; height 40px
KeyCap hint: background rgba(255,255,255,0.10); radius 7px; padding 2px 6px; 12px; color #C9C9CF
Text: primary #F5F5F7; secondary #A1A1AA; muted #71717A
Accent: live green #22C55E; record red #EF4444; warn amber #F59E0B; link blue #60A5FA
Danger button: "End" background #EF4444, hover #DC2626, white text, radius 12px
Status dots: 8px circles: red = capturing, green = healthy, amber = reconnecting, grey = off
Motion: 150ms ease-out for hover; 200ms for panel expand; no bouncy animations
Light theme: mirror tokens (glass rgba(250,250,252,0.88), text #18181B)
Icons: lucide-react, 18px, stroke 1.75
B3. Overlay layout (matches your screenshot; Windows uses Ctrl instead of ⌘)
┌──────────────────────────────────────────────────────────────────────────────────┐
│ [🖥•][🎙•] │ Answer [Ctrl ↵] │ Screenshot [Ctrl ⇧ ↵] │ Chat [Ctrl ⇧ Space] │ [✥][⤡][⋮] [ End ] │ ← Row 1: Control bar
└──────────────────────────────────────────────────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────────────────────────┐
│ [▮▮▮] │ (How would you)(design a rate)(limiter for a)(public API?) │ Clear [Ctrl⇧⌫] │ [⛶] │ ← Row 2: Live bar
└──────────────────────────────────────────────────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────────────────────────┐
│ [Ctrl Alt ←] [Ctrl Alt →] 2/7 ⚡ 640 ms Clear [Ctrl Alt ⌫] [↗] │ ← Row 3 header
│ 💬 How would you design a rate limiter for a public API? [⧉] │
│ Token bucket per API key, stored in Redis. │ ← first line (bold-ish, larger)
│ • Refill logic: R tokens/sec up to a burst of B; atomic decrement via Lua. │
│ • On empty: reject with 429 + Retry-After. │
│ • Scaling: shard by key hash; hot counters in memory with async flush. │
│ Trade-off: sliding-window log is more precise but costs O(requests) memory. │
│ Answer · 14:32 👍 👎 [Expand ⇧E] [Deeper ⇧D] [Shorter] │
│ (chips) [Redis Lua] [Retry-After] [sliding window] ← jargon chips (tap = explain) │
└──────────────────────────────────────────────────────────────────────────────────┘

Row 1 (control bar): system-audio icon and mic icon, each with a status dot (red = capturing). Click to mute or unmute. Then the Answer, Screenshot and Chat pill buttons with keycap hints, then Move (drag handle), Collapse (shrink to Row 1 only), the ⋮ menu (mode, stealth, opacity, teleprompter, phone pairing, settings) and the red End button.
Row 2 (live bar): a green animated level meter that pulses with "Them" audio. Live transcript of the current question as word-group chips (about 3 words each, partial words in italics, scrolling left). Clear transcript. Fullscreen/expand toggle.
Row 3 (answer panel): history back/next with a counter, a ⚡ latency badge, clear, pop-out. Then the question line with a copy button, then the answer (first line larger), then a footer with the source ("Answer", "Bank", "Draft", "Deep"), time, thumbs, Expand / Deeper / Shorter, and jargon chips.
Collapsed state: Row 1 only. Chat state: an input slides in under Row 2. Draft state: the answer text shows at 60% opacity with a pulsing "draft" tag until the question is confirmed.

B4. Session Setup Wizard (4 steps, fast; everything except company and resume is optional)
Basics: session type (Interview / Sales call / Client meeting / General), company name (autocomplete from past sessions), role title, round type (HR screen, technical, coding, system design, behavioral, managerial, final), interviewer name(s) + optional LinkedIn URL, language, scheduled time.
Resume: a resume library grid (upload PDF/DOCX once; each card shows name, role headline, last used). Select one, or upload a new one. Preview the parsed resume and edit the summary.
Job description: a big paste box, or Import from URL. The app pulls the page text, then the LLM extracts requirements, must-have skills and responsibilities into editable chips. For sales mode, this step becomes "Prospect / Deal context" (company, pain points, product, pricing playbook).
Style and instructions: answer format, length/depth, tone, coding language, custom instructions (20k characters), Auto Answer on or off, model lane (Fast / Balanced / Quality). The Start session button opens the overlay. A Save for later button creates a "Ready to start" session on the dashboard. After step 3, the prep pack starts generating in the background (B6). A progress chip shows "Prep pack 3/5".
B5. Speed engine: our main advantage

Target latency budget (measured from the moment the interviewer stops speaking):

Stage Target
End-of-turn detected (Deepgram Flux model-based turn detection, ~260 ms median) ≤ 300 ms
Answer-bank match (local embedding + cosine) ≤ 60 ms → instant answer
Speculative draft already streaming (started on the early end-of-turn signal, before the turn is confirmed) first words visible at 0–300 ms
Fast-lane LLM time to first token (Groq/Cerebras-class providers, ~0.2–0.3 s) ≤ 300 ms
First line on screen (typical) ≤ 800 ms
Full short answer ≤ 2 s

Techniques (all of these are required):

Turn detection, not silence timers. Use Deepgram Flux (English): it emits StartOfTurn, EagerEndOfTurn, TurnResumed and EndOfTurn. Enable early turn detection (eager_eot_threshold≈0.5–0.6, eot_threshold≈0.75–0.8). For other languages: Nova-3 or Speechmatics streaming with endpointing, plus our own turn detector (punctuation + silence + a tiny classifier).
Speculative drafting. On EagerEndOfTurn, start generating with the fast model and show the draft at 60% opacity. On TurnResumed, cancel it. On EndOfTurn: if the final transcript is about the same (normalised edit distance < 0.15), promote the draft; otherwise restart.
Pre-written answer bank. The prep pack writes 30–60 likely questions + answers. Embed them locally (transformers.js, bge-small or all-MiniLM). When a question arrives, if similarity ≥ 0.86, show the bank answer instantly, then refine it quietly if needed.
Two-speed answers. The fast lane (open model on Groq/Cerebras, or Gemini Flash / GPT mini class) writes the first line and bullets. The Deeper key (Ctrl+Shift+D) or auto-detected coding/system-design questions go to the quality lane (Claude / GPT / Gemini Pro class) and stream in below.
Small, cached prompts. Static prefix (system prompt + resume summary ≤ 800 tokens + JD summary ≤ 400 + instructions) is built once per session and sent in the same order every time, so provider prompt caching kicks in. Dynamic part: last ~6 turns + the question.
Warm everything. Open speech-to-text sockets when the session starts (before the call), keep LLM HTTP connections alive (an undici Agent with keep-alive), send one tiny warm-up request per provider at session start, and pre-load the embedding model.
Fast pipes. Audio in 40–80 ms frames over a MessagePort (not ipcRenderer per chunk). Tokens batched to the UI on requestAnimationFrame. Markdown parsing done incrementally, so the whole answer isn't re-parsed on every token.
Short outputs by default. First line ≤ 20 words, max ~350 tokens unless the user asks for Expand or Deeper.
Always measure. Every answer records t_speech_end, t_eot, t_llm_start, t_first_token and t_done. The ⚡ badge shows "speech end → first word". A Settings › Diagnostics page shows p50/p95.
B6. Prep pack (generated in the background after the wizard)
Company brief: what they do, products, recent news, culture, and why this role exists. Uses an LLM with web search when available; otherwise only the JD and company name, clearly marked "from JD only".
Role map: JD requirements matched to resume evidence, plus gaps and how to address them.
Predicted questions (30–60) by type: intro, behavioral (STAR), technical for the stack, company-specific, salary/notice period, "questions to ask them".
Answer bank: answers to each of those, in the user's chosen format and voice, grounded in the resume. Editable by the user.
Story bank: 5–8 STAR stories pulled from the resume, reused across behavioral answers.
Vocabulary: company, product, tech and interviewer names sent to speech-to-text keyword boosting.
Interviewer brief (if a name or LinkedIn is given and web search is on): role, background, talking points.
