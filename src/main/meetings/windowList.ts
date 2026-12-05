/**
 * Lists the visible top-level windows (title + process name) cheaply.
 *
 * Windows: one long-lived PowerShell helper calls user32 EnumWindows (compiled once with
 * Add-Type) each time it's asked, and answers with one JSON line. Asking costs a few ms of CPU;
 * starting it once costs about a second. It also reports its own CPU time, so the caller can
 * check the budget. (desktopCapturer.getSources costs ~55 ms of CPU per call: over 1% at 5 s.)
 *
 * Other systems: desktopCapturer (titles only), polled less often by the caller.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'

export interface WindowInfo {
  title: string
  /** Process name without ".exe" ('' when unknown). */
  process: string
}

export interface WindowList {
  windows: WindowInfo[]
  /** The helper's total CPU time so far (ms), or null when not measured. */
  cpuMs: number | null
}

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class CpWindows {
  delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static List<string> List() {
    var found = new List<string>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      int n = GetWindowTextLength(h);
      if (n == 0) return true;
      var sb = new StringBuilder(n + 1);
      GetWindowText(h, sb, sb.Capacity);
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      found.Add(pid + "\t" + sb.ToString());
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$names = @{}
$self = [Diagnostics.Process]::GetCurrentProcess()
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $out = New-Object System.Collections.Generic.List[object]
  foreach ($entry in [CpWindows]::List()) {
    $tab = $entry.IndexOf([char]9)
    $procId = [int]$entry.Substring(0, $tab)
    if (-not $names.ContainsKey($procId)) {
      try { $names[$procId] = [Diagnostics.Process]::GetProcessById($procId).ProcessName } catch { $names[$procId] = '' }
    }
    $out.Add(@{ p = $names[$procId]; t = $entry.Substring($tab + 1) })
  }
  $self.Refresh()
  [Console]::Out.WriteLine((@{ w = $out; cpu = $self.TotalProcessorTime.TotalMilliseconds } | ConvertTo-Json -Compress -Depth 3))
}
`

/** The helper's reply: the windows and its CPU time. */
export function parseReply(line: string): WindowList {
  const raw = JSON.parse(line) as { w?: unknown; cpu?: unknown }
  const list = Array.isArray(raw.w) ? raw.w : raw.w && typeof raw.w === 'object' ? [raw.w] : []
  return {
    windows: list
      .filter((x): x is { p?: unknown; t?: unknown } => !!x && typeof x === 'object')
      .map((x) => ({ title: String(x.t ?? ''), process: String(x.p ?? '') }))
      .filter((x) => x.title),
    cpuMs: typeof raw.cpu === 'number' ? raw.cpu : null
  }
}

const START_TIMEOUT_MS = 20_000
const REPLY_TIMEOUT_MS = 5_000

/** The PowerShell helper (Windows). One request at a time. */
export class WindowsWindowLister {
  private child: ChildProcessWithoutNullStreams | null = null
  private ready: Promise<void> | null = null
  private waiting: ((line: string) => void) | null = null

  private start(): Promise<void> {
    if (this.ready) return this.ready
    const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64')
    const child = spawn(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encoded
      ],
      { windowsHide: true, stdio: 'pipe' }
    )
    this.child = child
    const lines = createInterface({ input: child.stdout })
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('The window helper didn’t start.')),
        START_TIMEOUT_MS
      )
      let started = false
      lines.on('line', (line) => {
        if (!started) {
          if (line.trim() === 'ready') {
            started = true
            clearTimeout(timer)
            resolve()
          }
          return
        }
        const waiting = this.waiting
        this.waiting = null
        waiting?.(line)
      })
      let stderr = ''
      child.stderr.on('data', (d: Buffer) => {
        stderr = (stderr + d.toString()).slice(-500)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        if (this.child === child) {
          this.child = null
          this.ready = null
        }
        if (!started) reject(new Error(`The window helper stopped (${code}): ${stderr.trim()}`))
      })
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    this.ready.catch(() => this.dispose())
    return this.ready
  }

  async list(): Promise<WindowList> {
    await this.start()
    const child = this.child
    if (!child) throw new Error('The window helper stopped.')
    if (this.waiting) throw new Error('A window check is already running.')
    return new Promise<WindowList>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = null
        reject(new Error('The window helper didn’t answer.'))
        this.dispose() // stuck: start a fresh one next time
      }, REPLY_TIMEOUT_MS)
      this.waiting = (line) => {
        clearTimeout(timer)
        try {
          resolve(parseReply(line))
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      }
      child.stdin.write('list\n')
    })
  }

  dispose(): void {
    const child = this.child
    this.child = null
    this.ready = null
    this.waiting = null
    if (child && !child.killed) {
      child.stdin.end()
      child.kill()
    }
  }
}
