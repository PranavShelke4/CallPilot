/**
 * The phone link's mobile page (served by server.ts): Row 2 and the answer panel in large text,
 * with Answer / Deeper / Shorter. Plain HTML / CSS / JS strings (no build step); the answer's
 * markdown is rendered with DOM text nodes only, never innerHTML.
 */
import type { PhonePage } from './server'

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="robots" content="noindex">
<title>CallPilot</title>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<header>
  <span id="dot" class="dot" aria-hidden="true"></span>
  <span id="status">Connecting…</span>
  <span class="spacer"></span>
  <button id="smaller" type="button" aria-label="Smaller text">A−</button>
  <button id="bigger" type="button" aria-label="Bigger text">A+</button>
</header>
<main>
  <section id="row2" aria-label="Them">
    <div class="label">Them <span id="speaking" class="speaking" hidden>speaking…</span></div>
    <p id="them" class="them"></p>
    <p id="question" class="question" hidden></p>
  </section>
  <section id="panel" aria-label="Answer" aria-live="polite">
    <div id="title" class="title"></div>
    <div id="answer" class="answer"><p class="muted">Answers show here.</p></div>
    <div id="deeperWrap" hidden><div class="divider">Deeper</div><div id="deeper" class="answer"></div></div>
  </section>
  <p id="notice" class="notice" hidden></p>
</main>
<footer>
  <button id="btnAnswer" type="button" class="primary">Answer</button>
  <button id="btnDeeper" type="button">Deeper</button>
  <button id="btnShorter" type="button">Shorter</button>
</footer>
<script src="/app.js"></script>
</body>
</html>
`

const css = `:root{--fs:22px;--bg:#0b0d12;--fg:#f3f4f6;--muted:#9ca3af;--accent:#38bdf8;--card:#141821;--line:#262b36}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font:var(--fs)/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;-webkit-text-size-adjust:100%}
body{display:flex;flex-direction:column;min-height:100dvh}
header{display:flex;align-items:center;gap:.5rem;padding:calc(env(safe-area-inset-top) + 10px) 14px 10px;font-size:15px;color:var(--muted);border-bottom:1px solid var(--line)}
header button{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:4px 10px;font-size:15px}
.spacer{flex:1}
.dot{width:10px;height:10px;border-radius:50%;background:#6b7280}
.dot.on{background:#22c55e}.dot.wait{background:#f59e0b}
main{flex:1;overflow:auto;padding:14px 16px 8px}
section{margin-bottom:14px}
.label{font-size:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
.speaking{color:var(--accent);text-transform:none;letter-spacing:0;margin-left:.4em}
.them{margin:.2em 0;color:#d1d5db;font-size:.9em}
.question{margin:.4em 0 0;padding:.4em .6em;border-left:3px solid var(--accent);background:var(--card);border-radius:6px;font-weight:600}
#panel{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px}
.title{font-size:.8em;color:var(--muted);margin-bottom:.3em}
.answer p{margin:.35em 0}.answer ul,.answer ol{margin:.3em 0;padding-left:1.2em}.answer li{margin:.2em 0}
.answer .h{font-weight:700;margin:.6em 0 .2em}
.answer code{font-family:ui-monospace,Consolas,monospace;font-size:.85em;background:#0f1218;border-radius:4px;padding:0 .25em}
.answer pre{background:#0f1218;border-radius:8px;padding:.6em;overflow:auto;font-size:.7em;line-height:1.4}
.answer pre code{background:none;padding:0}
.answer.streaming::after{content:"▍";color:var(--accent);animation:blink 1s steps(1) infinite}
.answer.draft{opacity:.75}
@keyframes blink{50%{opacity:0}}
.muted{color:var(--muted)}
.divider{margin:.8em 0 .3em;font-size:14px;color:var(--accent);text-transform:uppercase;letter-spacing:.06em;border-top:1px solid var(--line);padding-top:.5em}
.notice{font-size:15px;padding:.5em .7em;border-radius:8px;background:#3b1d1d;color:#fecaca}
.notice.info{background:#14283a;color:#bae6fd}
footer{display:grid;grid-template-columns:1.3fr 1fr 1fr;gap:10px;padding:10px 14px calc(env(safe-area-inset-bottom) + 12px);border-top:1px solid var(--line);background:var(--bg)}
footer button{font-size:18px;font-weight:600;padding:16px 8px;border-radius:12px;border:1px solid var(--line);background:var(--card);color:var(--fg);touch-action:manipulation}
footer button.primary{background:var(--accent);color:#04121c;border-color:var(--accent)}
footer button:disabled{opacity:.4}
footer button:active:not(:disabled){transform:scale(.97)}
`

const js = `'use strict';
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var token = null;
  var m = /(?:^#|&)t=([A-Za-z0-9_-]{20,64})/.exec(location.hash);
  if (m) { token = m[1]; history.replaceState(null, '', location.pathname); }
  var device = sessionStorage.getItem('cp-device');
  var ws = null, stopped = false, retry = 0, state = null;

  // Text size (kept on this phone).
  var fs = Number(localStorage.getItem('cp-fs')) || 22;
  function applyFs() { document.documentElement.style.setProperty('--fs', fs + 'px'); localStorage.setItem('cp-fs', String(fs)); }
  applyFs();
  $('smaller').onclick = function () { fs = Math.max(16, fs - 2); applyFs(); };
  $('bigger').onclick = function () { fs = Math.min(40, fs + 2); applyFs(); };

  // Keep the screen on while it's open.
  var lock = null;
  function wake() { if (navigator.wakeLock && document.visibilityState === 'visible') navigator.wakeLock.request('screen').then(function (l) { lock = l; }).catch(function () {}); }
  document.addEventListener('visibilitychange', wake);

  function setStatus(text, cls) { $('status').textContent = text; $('dot').className = 'dot ' + (cls || ''); }
  function notice(text, tone) {
    var n = $('notice');
    n.textContent = text; n.className = 'notice ' + (tone || ''); n.hidden = !text;
    if (text && tone === 'info') setTimeout(function () { if (n.textContent === text) n.hidden = true; }, 4000);
  }

  // Minimal markdown with text nodes only: code fences, headings, bullets, **bold**, \`code\`.
  function inline(parent, text) {
    var parts = text.split(/(\\*\\*[^*]+\\*\\*|\`[^\`]+\`)/);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p) continue;
      var el;
      if (p.slice(0, 2) === '**' && p.slice(-2) === '**' && p.length > 4) { el = document.createElement('strong'); el.textContent = p.slice(2, -2); }
      else if (p[0] === '\`' && p[p.length - 1] === '\`' && p.length > 2) { el = document.createElement('code'); el.textContent = p.slice(1, -1); }
      else el = document.createTextNode(p);
      parent.appendChild(el);
    }
  }
  function render(target, text) {
    target.textContent = '';
    var lines = text.split('\\n'), list = null, code = null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (/^\\s*\`\`\`/.test(line)) {
        if (code) { code = null; } else { var pre = document.createElement('pre'); code = document.createElement('code'); pre.appendChild(code); target.appendChild(pre); list = null; }
        continue;
      }
      if (code) { code.textContent += (code.textContent ? '\\n' : '') + line; continue; }
      var bullet = /^\\s*(?:[-*•]|\\d+[.)])\\s+(.*)$/.exec(line);
      if (bullet) {
        if (!list) { list = document.createElement(/^\\s*\\d/.test(line) ? 'ol' : 'ul'); target.appendChild(list); }
        var li = document.createElement('li'); inline(li, bullet[1]); list.appendChild(li); continue;
      }
      list = null;
      if (!line.trim()) continue;
      var h = /^#{1,6}\\s+(.*)$/.exec(line);
      var el = document.createElement(h ? 'div' : 'p');
      if (h) el.className = 'h';
      inline(el, h ? h[1] : line);
      target.appendChild(el);
    }
  }

  function draw() {
    var s = state;
    if (!s) return;
    setStatus(s.listening ? 'Listening' : 'Paused', s.listening ? 'on' : 'wait');
    $('them').textContent = s.them.text || '…';
    $('speaking').hidden = !s.them.speaking;
    $('question').hidden = !s.question;
    $('question').textContent = s.question || '';
    var a = s.answer, ans = $('answer');
    if (!a) {
      $('title').textContent = '';
      ans.className = 'answer'; ans.textContent = '';
      var p = document.createElement('p'); p.className = 'muted'; p.textContent = 'Answers show here.'; ans.appendChild(p);
      $('deeperWrap').hidden = true;
    } else {
      $('title').textContent = a.title;
      if (a.state === 'thinking' && !a.text) { ans.textContent = ''; var t = document.createElement('p'); t.className = 'muted'; t.textContent = 'Thinking…'; ans.appendChild(t); }
      else if (a.state === 'error') { ans.textContent = ''; var e = document.createElement('p'); e.className = 'muted'; e.textContent = 'That answer failed. Try Answer again.'; ans.appendChild(e); }
      else render(ans, a.text);
      ans.className = 'answer' + (a.state === 'streaming' ? ' streaming' : '') + (a.kind === 'draft' ? ' draft' : '');
      $('deeperWrap').hidden = !a.deeper;
      if (a.deeper) { render($('deeper'), a.deeper.text || '…'); $('deeper').className = 'answer' + (a.deeper.state === 'streaming' ? ' streaming' : ''); }
    }
    var busy = a && (a.state === 'thinking' || a.state === 'streaming');
    $('btnDeeper').disabled = !a || a.state !== 'done' || !!a.deeper;
    $('btnShorter').disabled = !a || busy || !a.text;
  }

  function send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
  function act(action) {
    if (!ws || ws.readyState !== 1) return notice('Not connected.', 'error');
    send({ type: 'action', action: action, id: state && state.answer ? state.answer.id : undefined });
    if (navigator.vibrate) navigator.vibrate(15);
  }
  $('btnAnswer').onclick = function () { act('answer'); };
  $('btnDeeper').onclick = function () { act('deeper'); };
  $('btnShorter').onclick = function () { act('shorter'); };

  function connect() {
    if (stopped) return;
    setStatus(retry ? 'Reconnecting…' : 'Connecting…', 'wait');
    ws = new WebSocket('wss://' + location.host + '/ws');
    ws.onopen = function () {
      retry = 0;
      if (token) send({ type: 'hello', token: token });
      else if (device) send({ type: 'hello', device: device });
      else { stopped = true; setStatus('Not paired', ''); notice('Scan the QR code in CallPilot (⋮ › Pair phone) to connect.', 'error'); ws.close(); }
    };
    ws.onmessage = function (ev) {
      var msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.type === 'welcome') { device = msg.device; token = null; sessionStorage.setItem('cp-device', device); notice('Connected to CallPilot.', 'info'); wake(); }
      else if (msg.type === 'state') { state = msg.state; draw(); }
      else if (msg.type === 'notice') notice(msg.text, msg.tone);
      else if (msg.type === 'denied') { stopped = true; sessionStorage.removeItem('cp-device'); setStatus('Disconnected', ''); notice(msg.reason, 'error'); }
    };
    ws.onclose = function (ev) {
      if (lock) { lock.release().catch(function () {}); lock = null; }
      if (ev.code === 4001 || ev.code === 4000) stopped = true;
      if (stopped) { if ($('status').textContent !== 'Disconnected' && $('status').textContent !== 'Not paired') setStatus('Disconnected', ''); return; }
      retry++;
      setTimeout(connect, Math.min(10000, 500 * Math.pow(2, retry)));
    };
  }
  connect();
})();
`

export const PHONE_PAGE: PhonePage = { html, css, js }
