<#
.SYNOPSIS
  Checks overlay sizing and placement at several display scale factors (Windows only).

.DESCRIPTION
  For each scale, launches the built app with Chromium's --force-device-scale-factor and a
  throwaway data folder (CALLPILOT_USER_DATA), then reads the overlay's real pixel bounds
  through Win32 and checks:
    - size is 520x420 DIP times the scale
    - it sits top-center of the work area, 40 DIP from the top
    - size does not drift after Ctrl+Right/Ctrl+Left moves, after the 2-second
      always-on-top re-assert has run, or across a relaunch

  --force-device-scale-factor emulates the scale inside Chromium. It exercises the same
  DIP <-> pixel rounding as real Windows display scaling, but not WM_DPICHANGED handling
  when a window moves between monitors with different scales.

  Run `npm run build` first. Close any running CallPilot: its global shortcuts would
  take the move keys.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/windows/dpi-check.ps1
  powershell -ExecutionPolicy Bypass -File scripts/windows/dpi-check.ps1 -Scales 1.25,1.75
  npm run check:dpi
#>
param(
  # Comma-separated scale factors (a string, so it also works with powershell -File).
  [string]$Scales = '1,1.25,1.5,2',
  [int]$MovePairs = 10
)
$scaleList = $Scales -split ',' | ForEach-Object { [double]::Parse($_.Trim(), [Globalization.CultureInfo]::InvariantCulture) }

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$electron = Join-Path $root 'node_modules/electron/dist/electron.exe'
if (-not (Test-Path (Join-Path $root 'out/main/index.js'))) { throw 'Run "npm run build" first.' }
if (Get-Process electron -ErrorAction SilentlyContinue) {
  Write-Warning 'Electron is already running. If it is CallPilot, its global shortcuts will block the move test.'
}

Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class DpiCheck {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static IntPtr Find(uint pid, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h)) return true;
      var sb = new StringBuilder(256); GetWindowText(h, sb, 256);
      if (sb.ToString() == title) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
# Per-monitor DPI aware, so Win32 reports real pixels.
[void][DpiCheck]::SetProcessDpiAwarenessContext([IntPtr](-4))

function Get-Rect([IntPtr]$hwnd) {
  $r = New-Object DpiCheck+RECT
  [void][DpiCheck]::GetWindowRect($hwnd, [ref]$r)
  [pscustomobject]@{ X = $r.L; Y = $r.T; W = $r.R - $r.L; H = $r.B - $r.T }
}

function Get-WorkArea([IntPtr]$hwnd) {
  $mi = New-Object DpiCheck+MONITORINFO
  $mi.cbSize = [Runtime.InteropServices.Marshal]::SizeOf($mi)
  [void][DpiCheck]::GetMonitorInfo([DpiCheck]::MonitorFromWindow($hwnd, 2), [ref]$mi)
  $w = $mi.rcWork
  [pscustomobject]@{ X = $w.L; Y = $w.T; W = $w.R - $w.L; H = $w.B - $w.T }
}

function Send-CtrlArrow([byte]$vk) {
  [DpiCheck]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [DpiCheck]::keybd_event($vk, 0, 1, [UIntPtr]::Zero)
  [DpiCheck]::keybd_event($vk, 0, 3, [UIntPtr]::Zero)
  [DpiCheck]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 120
}

function Start-Overlay([double]$scale, [string]$dataDir) {
  $env:CALLPILOT_USER_DATA = $dataDir
  try {
    $proc = Start-Process -FilePath $electron -WorkingDirectory $root -PassThru `
      -ArgumentList @('.', "--force-device-scale-factor=$scale")
  } finally {
    Remove-Item Env:CALLPILOT_USER_DATA
  }
  $deadline = (Get-Date).AddSeconds(20)
  do {
    Start-Sleep -Milliseconds 250
    $hwnd = [DpiCheck]::Find([uint32]$proc.Id, 'CallPilot')
  } while ($hwnd -eq [IntPtr]::Zero -and (Get-Date) -lt $deadline)
  if ($hwnd -eq [IntPtr]::Zero) { Stop-Process -Id $proc.Id -Force; throw "Overlay did not appear at scale $scale" }
  Start-Sleep -Milliseconds 800 # let ready-to-show and the initial setBounds settle
  [pscustomobject]@{ Process = $proc; Hwnd = $hwnd }
}

function Stop-Overlay($app) {
  # WM_CLOSE: closes the overlay normally, so it saves its bounds like a real quit.
  [void][DpiCheck]::PostMessage($app.Hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
  if (-not $app.Process.WaitForExit(10000)) { Stop-Process -Id $app.Process.Id -Force }
  Get-Process electron -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -eq $electron -and $_.StartTime -ge $app.Process.StartTime } |
    Stop-Process -Force -ErrorAction SilentlyContinue
}

function Test-Near([int]$actual, [int]$expected, [int]$tolerance = 2) {
  [Math]::Abs($actual - $expected) -le $tolerance
}

$results = @()
foreach ($scale in $scaleList) {
  $dataDir = Join-Path ([IO.Path]::GetTempPath()) ("callpilot-dpi-check-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $dataDir | Out-Null
  $failures = @()
  try {
    $app = Start-Overlay $scale $dataDir
    $initial = Get-Rect $app.Hwnd
    $work = Get-WorkArea $app.Hwnd

    $expW = [Math]::Round(520 * $scale); $expH = [Math]::Round(420 * $scale)
    if (-not (Test-Near $initial.W $expW) -or -not (Test-Near $initial.H $expH)) {
      $failures += "size $($initial.W)x$($initial.H), expected ${expW}x${expH}"
    }
    $centerOffset = ($initial.X + $initial.W / 2) - ($work.X + $work.W / 2)
    if ([Math]::Abs($centerOffset) -gt 2) { $failures += "not centered (off by $centerOffset px)" }
    $expTop = [Math]::Round(40 * $scale)
    if (-not (Test-Near ($initial.Y - $work.Y) $expTop)) {
      $failures += "top margin $($initial.Y - $work.Y) px, expected $expTop"
    }

    1..$MovePairs | ForEach-Object { Send-CtrlArrow 0x27; Send-CtrlArrow 0x25 }
    Start-Sleep -Milliseconds 600
    $afterMoves = Get-Rect $app.Hwnd
    $log = Get-Content (Join-Path $dataDir 'logs/main.log') -Raw -ErrorAction SilentlyContinue
    $moves = ([regex]::Matches([string]$log, 'Fired move(Right|Left)')).Count
    if ($moves -lt 2 * $MovePairs) { $failures += "only $moves of $(2 * $MovePairs) move shortcuts fired" }
    if ($afterMoves.W -ne $initial.W -or $afterMoves.H -ne $initial.H) {
      $failures += "size drifted after moves: $($afterMoves.W)x$($afterMoves.H)"
    }
    if ($afterMoves.X -ne $initial.X -or $afterMoves.Y -ne $initial.Y) {
      $failures += "position changed after move pairs: ($($afterMoves.X),$($afterMoves.Y))"
    }

    Start-Sleep -Seconds 5 # at least two always-on-top re-asserts
    $afterIdle = Get-Rect $app.Hwnd
    if ($afterIdle.W -ne $initial.W -or $afterIdle.H -ne $initial.H) {
      $failures += "size drifted while idle: $($afterIdle.W)x$($afterIdle.H)"
    }

    Stop-Overlay $app
    $app = Start-Overlay $scale $dataDir
    $relaunched = Get-Rect $app.Hwnd
    if (-not (Test-Near $relaunched.W $initial.W 1) -or -not (Test-Near $relaunched.H $initial.H 1)) {
      $failures += "size changed across relaunch: $($relaunched.W)x$($relaunched.H)"
    }
    Stop-Overlay $app

    $results += [pscustomobject]@{
      Scale     = "{0:P0}" -f $scale
      Expected  = "${expW}x${expH}"
      Initial   = "$($initial.W)x$($initial.H)"
      Moves     = "$($afterMoves.W)x$($afterMoves.H)"
      Idle      = "$($afterIdle.W)x$($afterIdle.H)"
      Relaunch  = "$($relaunched.W)x$($relaunched.H)"
      TopMargin = "$($initial.Y - $work.Y)/$expTop"
      Result    = if ($failures) { 'FAIL: ' + ($failures -join '; ') } else { 'PASS' }
    }
  } finally {
    Remove-Item -Recurse -Force $dataDir -ErrorAction SilentlyContinue
  }
}

$results | Format-Table -AutoSize | Out-String -Width 240
if ($results | Where-Object { $_.Result -ne 'PASS' }) { exit 1 }
