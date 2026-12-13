# SPDX-License-Identifier: AGPL-3.0-or-later
# Reckon tray for Windows (serve-dashboard-tray, D4): a pixel pet in the notification area that shows how
# `reckon serve` is doing, a menu to open the dashboard, connect an agent, cancel running jobs, pause new tasks, start or stop the
# service and toggle start with Windows, and one balloon per finished run and per new question.
#
# Run it hidden:  powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File reckon-tray.ps1
# It only talks to the service's API on 127.0.0.1. The token is read from the state folder into memory, used in the
# Authorization header and nowhere else: this script never writes, prints or logs it.
param(
  [string]$StateRoot = "",
  [string]$Node = "node",
  [string]$Companion = "",
  [int]$PollSeconds = 5
)

Set-StrictMode -Version 2
$ErrorActionPreference = "Stop"

# One tray per signed-in user: the installer starts the logon task right away, and a second start would add a
# second icon. The mutex lives as long as this process.
$trayIsFirst = $false
$trayMutex = New-Object System.Threading.Mutex($true, "Local\ReckonServeTray", [ref]$trayIsFirst)
if (-not $trayIsFirst) {
  # Field report 3.231.1: an install starts the tray while the old one still runs, and the old one kept its code (and
  # its bugs) until the next logon. The tray that starts now replaces the running one in this session.
  $mySession = (Get-Process -Id $PID).SessionId
  foreach ($old in @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe'" -ErrorAction SilentlyContinue)) {
    if ($old.ProcessId -eq $PID -or $old.SessionId -ne $mySession) { continue }
    if ([string]$old.CommandLine -notmatch "reckon-tray\.ps1") { continue }
    try { Stop-Process -Id $old.ProcessId -Force -ErrorAction Stop } catch { }
  }
  try { $trayIsFirst = $trayMutex.WaitOne(10000) } catch [System.Threading.AbandonedMutexException] { $trayIsFirst = $true }
  if (-not $trayIsFirst) { exit 0 }
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent (Split-Path -Parent $here)
if (-not $Companion) { $Companion = Join-Path $repo "core\scripts\reckon-companion.mjs" }
if (-not $StateRoot) {
  if ($env:CLAUDE_PLUGIN_DATA) { $StateRoot = Join-Path $env:CLAUDE_PLUGIN_DATA "state" }
  else { $StateRoot = Join-Path ([System.IO.Path]::GetTempPath()) "reckon-companion" }
}
$serveDir = Join-Path $StateRoot "serve"
$petDir = Join-Path $repo "core\scripts\lib\serve-ui\pets"

# One icon per state; the same sprites as the dashboard (64 px PNG, scaled by the shell).
$icons = @{}
foreach ($pair in @(@("down", "pet-robot-cancelled"), @("idle", "pet-cat-idle"), @("paused", "pet-cat-idle"), @("working", "pet-fox-working"), @("waiting", "pet-owl-waiting"), @("failed", "pet-dog-failed"), @("done", "pet-dog-done"))) {
  $file = Join-Path $petDir ($pair[1] + ".png")
  if (Test-Path $file) {
    $bitmap = New-Object System.Drawing.Bitmap $file
    $icons[$pair[0]] = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
  } else {
    $icons[$pair[0]] = [System.Drawing.SystemIcons]::Application
  }
}

function Read-ServeInfo {
  try {
    $info = Get-Content -Raw -Encoding UTF8 (Join-Path $serveDir "serve.json") | ConvertFrom-Json
    $secret = (Get-Content -Raw -Encoding UTF8 (Join-Path $serveDir "token")).Trim()
    return @{ Port = [int]$info.port; Secret = $secret }
  } catch {
    return $null
  }
}

function Invoke-Serve([string]$Method, [string]$Path) {
  $svc = Read-ServeInfo
  if (-not $svc) { return $null }
  try {
    return Invoke-RestMethod -Method $Method -Uri ("http://127.0.0.1:{0}{1}" -f $svc.Port, $Path) -Headers @{ Authorization = ("Bearer " + $svc.Secret); "X-Reckon-Client" = "tray" } -TimeoutSec 4 -UseBasicParsing
  } catch {
    return $null
  }
}

# serve-pet: the icons show the service's own pet (chosen in the dashboard's Pet settings), drawn by the service.
# The files above stay as the fallback (no service yet, or an older one); the pet is checked at most every 30 s.
function Get-PetIcon([string]$State) {
  $svc = Read-ServeInfo
  if (-not $svc) { return $null }
  $auth = @{ Authorization = ("Bearer " + $svc.Secret) }
  $wc = New-Object System.Net.WebClient
  try {
    $wc.Headers.Add("Authorization", $auth.Authorization)
    $wc.Headers.Add("X-Reckon-Client", "tray")
    $bytes = $wc.DownloadData(("http://127.0.0.1:{0}/api/pet/icon?state={1}&size=32" -f $svc.Port, $State))
    $stream = New-Object System.IO.MemoryStream(, $bytes)
    $bitmap = New-Object System.Drawing.Bitmap $stream
    return [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
  } catch {
    return $null
  } finally {
    $wc.Dispose()
  }
}
$script:petKind = ""
$script:petCheckedAt = [DateTime]::MinValue
function Update-PetIcons {
  if (([DateTime]::UtcNow - $script:petCheckedAt).TotalSeconds -lt 30) { return }
  $script:petCheckedAt = [DateTime]::UtcNow
  $pet = Invoke-Serve "GET" "/api/pet"
  if (-not $pet) { return }
  $kind = [string]$pet.prefs.kind
  if ($kind -eq $script:petKind) { return }
  $fresh = @{}
  foreach ($state in @("down", "idle", "paused", "working", "waiting", "failed", "done")) {
    $icon = Get-PetIcon $state
    if (-not $icon) { return }
    $fresh[$state] = $icon
  }
  foreach ($key in @($fresh.Keys)) { $icons[$key] = $fresh[$key] }
  $script:petKind = $kind
}

# Run the companion and return its stdout. Under "Stop", Windows PowerShell 5.1 turns any line node writes to stderr
# into a terminating NativeCommandError, which would end the tray; here a failed call is just an empty answer.
function Invoke-Companion([string[]]$Arguments) {
  $ErrorActionPreference = "Continue"
  try {
    return (& $Node $Companion @Arguments 2>$null | Out-String)
  } catch {
    return ""
  }
}

# The workspaces the running service allows, remembered from its status, as repeated --workspace arguments.
$script:workspaces = @()
function Get-WorkspaceArgs {
  foreach ($ws in $script:workspaces) { "--workspace"; [string]$ws }
}

function Open-Dashboard([string]$Next = "") {
  $svc = Read-ServeInfo
  $minted = Invoke-Serve "POST" "/api/login-code"
  if (-not $svc -or -not $minted) { Show-Balloon "Reckon" "The service is not running." ""; return }
  $link = "http://127.0.0.1:{0}/login?code={1}" -f $svc.Port, [uri]::EscapeDataString($minted.code)
  if ($Next) { $link += "&next=" + [uri]::EscapeDataString($Next) }
  Start-Process $link | Out-Null
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icons["down"]
$tray.Text = "Reckon"
$tray.Visible = $true
$script:balloonTarget = ""

function Show-Balloon([string]$Title, [string]$Text, [string]$Target) {
  $script:balloonTarget = $Target
  $tray.BalloonTipTitle = $(if ($Title.Length -gt 63) { $Title.Substring(0, 60) + "..." } else { $Title })
  $tray.BalloonTipText = $(if ($Text.Length -gt 200) { $Text.Substring(0, 200) + "..." } else { $Text })
  $tray.ShowBalloonTip(5000)
}
$tray.add_BalloonTipClicked({ if ($script:balloonTarget) { Open-Dashboard $script:balloonTarget } else { Open-Dashboard } })
$tray.add_DoubleClick({ Open-Dashboard })

# -- the desktop pet (serve-pet) ------------------------------------------------------------------------------
# The service's pet in a small borderless window above every window, outside the browser, while the dashboard's
# Pet settings (or this tray's menu) has it on. The service draws each state as a strip of 8 frames with no
# half-transparent pixels, so one key colour makes the rest of the window see-through. Its place is kept in the
# service folder as desktop-pet.json; a click opens the dashboard at the job the pet is about.
function Invoke-ServeJson([string]$Path, $Body) {
  $svc = Read-ServeInfo
  if (-not $svc) { return $null }
  try {
    return Invoke-RestMethod -Method POST -Uri ("http://127.0.0.1:{0}{1}" -f $svc.Port, $Path) -Headers @{ Authorization = ("Bearer " + $svc.Secret); "X-Reckon-Client" = "tray" } -ContentType "application/json" -Body ($Body | ConvertTo-Json -Compress) -TimeoutSec 4 -UseBasicParsing
  } catch {
    return $null
  }
}

function Get-StripFrames([string]$Query, [int]$Size) {
  $svc = Read-ServeInfo
  if (-not $svc) { return $null }
  $auth = @{ Authorization = ("Bearer " + $svc.Secret) }
  $wc = New-Object System.Net.WebClient
  try {
    $wc.Headers.Add("Authorization", $auth.Authorization)
    $wc.Headers.Add("X-Reckon-Client", "tray")
    $bytes = $wc.DownloadData(("http://127.0.0.1:{0}/api/pet/strip?flat=1&size={1}&{2}" -f $svc.Port, $Size, $Query))
    $strip = New-Object System.Drawing.Bitmap (New-Object System.IO.MemoryStream(, $bytes))
    $frames = @()
    for ($i = 0; $i -lt [int]($strip.Width / $Size); $i++) {
      $frames += $strip.Clone((New-Object System.Drawing.Rectangle ($i * $Size), 0, $Size, $Size), $strip.PixelFormat)
    }
    return , $frames
  } catch {
    return $null
  } finally {
    $wc.Dispose()
  }
}

$script:desk = $null
$script:deskBox = $null
$script:deskTip = New-Object System.Windows.Forms.ToolTip
$script:deskFrames = @()
$script:deskFrame = 0
$script:deskMoving = $false
$script:deskKey = ""
$script:deskDown = @()
$script:deskDownKey = ""
$script:deskJob = ""
$script:deskDrag = $null
$script:deskSize = 0
$script:deskState = $null
$script:deskMood = ""
$script:deskSince = Get-Date
$script:deskSleeping = $false
$script:deskPrimed = $false
$script:chat = $null
$script:qc = $null
$deskPlaceFile = Join-Path $serveDir "desktop-pet.json"
$deskKeyColour = [System.Drawing.Color]::FromArgb(255, 255, 0, 255)
$deskSleepMinutes = 10

# A POST with a JSON body that keeps the service's refusal text: @{ ok; data; error }.
function Send-ServeJson([string]$Path, $Body, [int]$TimeoutSec = 8) {
  $svc = Read-ServeInfo
  if (-not $svc) { return @{ ok = $false; data = $null; error = "The service is not running." } }
  try {
    $data = Invoke-RestMethod -Method POST -Uri ("http://127.0.0.1:{0}{1}" -f $svc.Port, $Path) -Headers @{ Authorization = ("Bearer " + $svc.Secret); "X-Reckon-Client" = "tray" } -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Compress -Depth 8))) -TimeoutSec $TimeoutSec -UseBasicParsing
    return @{ ok = $true; data = $data; error = "" }
  } catch {
    $why = "The service refused it."
    try { $why = [string](($_.ErrorDetails.Message | ConvertFrom-Json).error) } catch { }
    return @{ ok = $false; data = $null; error = $why }
  }
}

function Play-PetSound([string]$Name) {
  $svc = Read-ServeInfo
  if (-not $svc) { return }
  $auth = @{ Authorization = ("Bearer " + $svc.Secret) }
  $wc = New-Object System.Net.WebClient
  try {
    $wc.Headers.Add("Authorization", $auth.Authorization)
    $wc.Headers.Add("X-Reckon-Client", "tray")
    $bytes = $wc.DownloadData(("http://127.0.0.1:{0}/api/pet/sound?name={1}" -f $svc.Port, $Name))
    $player = New-Object System.Media.SoundPlayer (New-Object System.IO.MemoryStream(, $bytes))
    $player.Play()
  } catch {
  } finally {
    $wc.Dispose()
  }
}

function Set-DeskPlace([int]$X, [int]$Y) {
  $size = $script:desk.Width
  $area = [System.Windows.Forms.Screen]::FromPoint((New-Object System.Drawing.Point ($X + [int]($size / 2)), ($Y + [int]($size / 2)))).WorkingArea
  $script:desk.Left = [Math]::Max($area.Left, [Math]::Min($area.Right - $size, $X))
  $script:desk.Top = [Math]::Max($area.Top, [Math]::Min($area.Bottom - $size, $Y))
}

function Save-DeskPlace {
  try {
    $text = (@{ x = $script:desk.Left; y = $script:desk.Top } | ConvertTo-Json -Compress)
    [System.IO.File]::WriteAllText($deskPlaceFile, $text, (New-Object System.Text.UTF8Encoding $false))
  } catch { }
}

# The pet's menu: the same choices as the dashboard pet's.
function New-DeskMenu {
  $m = New-Object System.Windows.Forms.ContextMenuStrip
  $chatItem = $m.Items.Add("Quick Chat")
  $chatItem.add_Click({ Show-QuickChat })
  $jobItem = $m.Items.Add("Open the job")
  $jobItem.add_Click({ if ($script:deskJob) { Open-Dashboard ("#/jobs/" + $script:deskJob) } })
  $cancelItem = $m.Items.Add("Cancel the run")
  $cancelItem.add_Click({
    $id = [string]$this.Tag
    if (-not $id) { return }
    $answer = [System.Windows.Forms.MessageBox]::Show("Cancel the run " + $id + "?", "Reckon", "YesNo", "Question")
    if ([string]$answer -ne "Yes") { return }
    [void](Invoke-Serve "POST" ("/api/jobs/" + $id + "/cancel"))
    Show-Balloon "Reckon" "The run is cancelled." ""
  })
  $seenItem = $m.Items.Add("Mark results as seen")
  $seenItem.add_Click({ [void](Send-ServeJson "/api/pet/seen" @{ all = $true }); $script:deskKey = ""; Update-DeskPet $true })
  $soundItem = $m.Items.Add("Turn sounds on")
  $soundItem.add_Click({ [void](Send-ServeJson "/api/pet" @{ desktopSounds = (-not [bool]$script:deskState.sounds) }); Update-DeskPet $true })
  $settingsItem = $m.Items.Add("Pet settings")
  $settingsItem.add_Click({ Open-Dashboard "#/pet" })
  $browserItem = $m.Items.Add("Move the pet to the browser")
  $browserItem.add_Click({ [void](Send-ServeJson "/api/pet" @{ desktop = $false }); Close-Desk })
  $tuckItem = $m.Items.Add("Tuck the pet away")
  $tuckItem.add_Click({ [void](Send-ServeJson "/api/pet" @{ shown = $false }); Close-Desk; Show-Balloon "Reckon" "The pet is tucked away. Bring it back in Pet settings." "#/pet" })
  $m.add_Opening({
    $items = $this.Items
    $listed = Invoke-Serve "GET" "/api/jobs?limit=50"
    $running = @()
    if ($listed) { $running = @($listed.jobs | Where-Object { ($_.status -eq "running" -or $_.status -eq "queued") -and $_.allowed }) }
    $items[2].Enabled = $running.Count -gt 0
    $items[2].Tag = $(if ($running.Count) { [string]$running[0].id } else { "" })
    $items[1].Enabled = [bool]$script:deskJob
    $items[3].Enabled = [bool]($script:deskState -and [int]$script:deskState.unread -gt 0)
    $items[4].Text = $(if ($script:deskState -and $script:deskState.sounds) { "Turn sounds off" } else { "Turn sounds on" })
  })
  return $m
}

function Show-Desk([int]$Size) {
  # By the size asked for, not the window's width: a scaled width would recreate (and so activate) the pet each poll.
  if ($script:desk -and $script:deskSize -eq $Size) { return }
  Close-Desk
  $form = New-Object System.Windows.Forms.Form
  $form.FormBorderStyle = "None"
  $form.ShowInTaskbar = $false
  $form.TopMost = $true
  $form.StartPosition = "Manual"
  $form.BackColor = $deskKeyColour
  $form.TransparencyKey = $deskKeyColour
  $form.ClientSize = New-Object System.Drawing.Size $Size, $Size
  $box = New-Object System.Windows.Forms.PictureBox
  $box.Dock = "Fill"
  $box.BackColor = $deskKeyColour
  $form.Controls.Add($box)
  $box.ContextMenuStrip = New-DeskMenu
  # serve-pet-drop: files and folders dropped on the pet go to the service, which suggests what to do with them.
  $box.AllowDrop = $true
  $box.add_DragEnter({ param($s, $e)
    if ($e.Data.GetDataPresent([System.Windows.Forms.DataFormats]::FileDrop)) { $e.Effect = [System.Windows.Forms.DragDropEffects]::Copy }
  })
  $box.add_DragDrop({ param($s, $e)
    $paths = @($e.Data.GetData([System.Windows.Forms.DataFormats]::FileDrop))
    Send-Drop $paths
  })
  $box.add_MouseDown({ param($s, $e)
    if ($e.Button -eq "Left") { $p = [System.Windows.Forms.Cursor]::Position; $script:deskDrag = @{ X = $p.X; Y = $p.Y; L = $script:desk.Left; T = $script:desk.Top; Moved = $false } }
  })
  $box.add_MouseMove({
    if (-not $script:deskDrag) { return }
    $p = [System.Windows.Forms.Cursor]::Position
    $dx = $p.X - $script:deskDrag.X
    $dy = $p.Y - $script:deskDrag.Y
    if (-not $script:deskDrag.Moved -and ([Math]::Abs($dx) + [Math]::Abs($dy)) -lt 4) { return }
    $script:deskDrag.Moved = $true
    Set-DeskPlace ($script:deskDrag.L + $dx) ($script:deskDrag.T + $dy)
    if ($script:chat -and $script:chat.Visible) { Set-ChatPlace }
  })
  $box.add_MouseUp({ param($s, $e)
    if ($e.Button -ne "Left" -or -not $script:deskDrag) { return }
    $moved = $script:deskDrag.Moved
    $script:deskDrag = $null
    # Any touch wakes the pet.
    $script:deskSince = Get-Date
    if ($script:deskSleeping) { $script:deskSleeping = $false; $script:deskKey = ""; Update-DeskPet $true }
    if ($moved) { Save-DeskPlace; return }
    Show-QuickChat
  })
  $script:desk = $form
  $script:deskBox = $box
  $script:deskSize = $Size
  $form.Show()
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  $x = $area.Right - $Size - 24
  $y = $area.Bottom - $Size - 24
  try {
    $saved = [System.IO.File]::ReadAllText($deskPlaceFile) | ConvertFrom-Json
    $x = [int]$saved.x
    $y = [int]$saved.y
  } catch { }
  Set-DeskPlace $x $y
}

function Close-Desk {
  if ($script:desk) { $script:desk.Close(); $script:desk.Dispose() }
  $script:desk = $null
  $script:deskBox = $null
  $script:deskKey = ""
}

function Set-DeskFrames($Frames, [bool]$Moving, [string]$Label) {
  $script:deskFrames = @($Frames)
  $script:deskFrame = 0
  $script:deskMoving = $Moving
  if ($script:deskBox -and $script:deskFrames.Count) { $script:deskBox.Image = $script:deskFrames[0] }
  if ($script:deskBox) { $script:deskTip.SetToolTip($script:deskBox, $Label) }
}

# -- drops on the desktop pet: the files (folders two levels deep) are read here and uploaded; nothing starts ---
$dropSkip = @(".git", ".hg", ".svn", "node_modules", ".reckon", "vendor", "dist", "build", "out", "target", ".venv", "venv", "__pycache__", ".next", ".cache", "coverage", ".idea", ".vscode", ".gradle")
function Add-DropFiles([string]$Full, [string]$Name, [int]$Depth, $Files, $Skipped) {
  if ($Files.Count -ge 40) { return }
  if (Test-Path -LiteralPath $Full -PathType Container) {
    $leaf = Split-Path -Leaf $Full
    if ($dropSkip -contains $leaf) { [void]$Skipped.Add(@{ path = $Name; reason = "a folder that is never read" }); return }
    if ($Depth -ge 2) { [void]$Skipped.Add(@{ path = $Name; reason = "deeper than two folders" }); return }
    foreach ($child in @(Get-ChildItem -LiteralPath $Full -Force -ErrorAction SilentlyContinue)) {
      Add-DropFiles $child.FullName ($Name + "/" + $child.Name) ($Depth + 1) $Files $Skipped
    }
    return
  }
  try {
    $info = Get-Item -LiteralPath $Full -Force
    if ($info.Length -gt 8MB) { [void]$Skipped.Add(@{ path = $Name; reason = "larger than 8 MB" }); return }
    [void]$Files.Add(@{ path = $Name; data = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($Full)) })
  } catch {
    [void]$Skipped.Add(@{ path = $Name; reason = "unreadable" })
  }
}


# -- Quick Chat on the desktop (serve-pet-chat-v2) -------------------------------------------------------------
# A compact dark panel anchored to the pet. One header everywhere (a move handle, Back, the title, Close); the
# service calls (reading a drop, the questions, the card) run in the background with their steps and Cancel, so the
# panel never freezes; the questions come one at a time; nothing starts before Start task on the card, which says in
# plain words what may change. Ctrl+Alt+Space opens it; Esc goes back, then closes; focus returns to the last window.
$uiSource = @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;
namespace ReckonUi {
  public static class Native {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int a, ref int v, int s);
    public static void Round(IntPtr h) {
      try { int v = 2; DwmSetWindowAttribute(h, 33, ref v, 4); int d = 1; DwmSetWindowAttribute(h, 20, ref d, 4); } catch { }
    }
    public static GraphicsPath Path(RectangleF r, float rad) {
      var p = new GraphicsPath();
      float d = Math.Min(rad * 2, Math.Min(r.Width, r.Height));
      if (d <= 0) { p.AddRectangle(r); return p; }
      p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
      p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
      p.CloseFigure(); return p;
    }
  }
  public class PanelForm : Form {
    public bool NoActivate;
    public Color Edge = Color.FromArgb(74, 74, 70);
    public PanelForm() { DoubleBuffered = true; }
    protected override bool ShowWithoutActivation { get { return NoActivate; } }
    protected override CreateParams CreateParams {
      get { var cp = base.CreateParams; cp.ClassStyle |= 0x20000; if (NoActivate) cp.ExStyle |= 0x08000000 | 0x00000008 | 0x00000080; return cp; }
    }
    protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); Native.Round(Handle); }
    protected override void OnPaint(PaintEventArgs e) {
      base.OnPaint(e);
      e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
      using (var pen = new Pen(Edge)) using (var p = Native.Path(new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f), 8)) e.Graphics.DrawPath(pen, p);
    }
  }
  public class Hotkey : NativeWindow {
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mod, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);
    public event EventHandler Pressed;
    public bool Ok;
    public Hotkey(uint mod, uint vk) { CreateHandle(new CreateParams()); Ok = RegisterHotKey(Handle, 1, mod | 0x4000, vk); }
    protected override void WndProc(ref Message m) { if (m.Msg == 0x0312 && Pressed != null) Pressed(this, EventArgs.Empty); base.WndProc(ref m); }
    public void Release() { UnregisterHotKey(Handle, 1); DestroyHandle(); }
  }
  public class Pill : Button {
    public Color Fill = Color.FromArgb(46, 46, 43), HoverFill = Color.FromArgb(58, 58, 54), Border = Color.FromArgb(116, 116, 110), Ring = Color.FromArgb(156, 184, 255);
    public float Radius = 10, BorderWidth = 1;
    public bool Left_ = false, Selected = false, Link = false;
    bool hover;
    public Pill() {
      SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.SupportsTransparentBackColor, true);
      FlatStyle = FlatStyle.Flat; FlatAppearance.BorderSize = 0; Cursor = Cursors.Hand; Padding = new Padding(12, 0, 12, 0);
    }
    public void Fit(int width) {
      var flags = TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix;
      if (width <= 0) {
        var s = TextRenderer.MeasureText(Text, Font, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
        Size = new Size(s.Width + Padding.Horizontal + 2, Math.Max(32, s.Height + 14));
      } else {
        var s = TextRenderer.MeasureText(Text, Font, new Size(width - Padding.Horizontal, int.MaxValue), flags);
        Size = new Size(width, Math.Max(32, s.Height + 18));
      }
    }
    protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
    protected override void OnPaint(PaintEventArgs e) {
      var g = e.Graphics;
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.Clear(Parent != null ? Parent.BackColor : BackColor);
      var focused = Focused && ShowFocusCues;
      float bw = Selected ? 2 : BorderWidth;
      using (var p = Native.Path(new RectangleF(bw / 2 + 0.5f, bw / 2 + 0.5f, Width - bw - 1.5f, Height - bw - 1.5f), Radius)) {
        using (var b = new SolidBrush(hover && Enabled ? HoverFill : Fill)) g.FillPath(b, p);
        if (bw > 0) using (var pen = new Pen(Selected ? Ring : Border, bw)) g.DrawPath(pen, p);
      }
      if (focused) using (var pen = new Pen(Ring, 2)) using (var p = Native.Path(new RectangleF(1, 1, Width - 3, Height - 3), Radius)) g.DrawPath(pen, p);
      var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix | (Left_ ? TextFormatFlags.Left : TextFormatFlags.HorizontalCenter);
      var color = Enabled ? ForeColor : Color.FromArgb(138, 138, 132);
      TextRenderer.DrawText(g, Text, Font, new Rectangle(Padding.Left, 0, Width - Padding.Horizontal, Height), color, flags);
      if (Link && hover) using (var pen = new Pen(color)) { var s = TextRenderer.MeasureText(Text, Font); int x = Left_ ? Padding.Left : (Width - s.Width) / 2; g.DrawLine(pen, x + 3, Height / 2 + s.Height / 2 - 2, x + s.Width - 3, Height / 2 + s.Height / 2 - 2); }
    }
  }
  public class Surface : Panel {
    public Color Fill = Color.FromArgb(34, 34, 33), Border = Color.FromArgb(74, 74, 70);
    public float Radius = 12, BorderWidth = 1;
    public Surface() { SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true); }
    protected override void OnPaint(PaintEventArgs e) {
      var g = e.Graphics;
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.Clear(Parent != null ? Parent.BackColor : BackColor);
      using (var p = Native.Path(new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f), Radius)) {
        using (var b = new SolidBrush(Fill)) g.FillPath(b, p);
        if (BorderWidth > 0) using (var pen = new Pen(Border, BorderWidth)) g.DrawPath(pen, p);
      }
    }
  }
  public class Spinner : Control {
    Timer t = new Timer(); float a;
    public Color Arc = Color.FromArgb(124, 158, 240);
    public Spinner() {
      SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
      Size = new Size(16, 16);
      if (SystemInformation.UIEffectsEnabled) { t.Interval = 60; t.Tick += (s, e) => { a = (a + 30) % 360; Invalidate(); }; t.Start(); }
    }
    protected override void Dispose(bool d) { if (d) t.Dispose(); base.Dispose(d); }
    protected override void OnPaint(PaintEventArgs e) {
      e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
      e.Graphics.Clear(Parent != null ? Parent.BackColor : BackColor);
      using (var pen = new Pen(Arc, 2.5f)) e.Graphics.DrawArc(pen, 2, 2, Width - 5, Height - 5, a, 270);
    }
  }
}
"@
$script:ui = $false
try {
  Add-Type -TypeDefinition $uiSource -ReferencedAssemblies System.Windows.Forms, System.Drawing -IgnoreWarnings -ErrorAction Stop
  $script:ui = $true
} catch { }

function New-Rgb([int]$R, [int]$G, [int]$B) { return [System.Drawing.Color]::FromArgb(255, $R, $G, $B) }
$chatBack = New-Rgb 25 25 24
$chatSurface = New-Rgb 34 34 33
$chatField = New-Rgb 43 43 41
$chatSecondary = New-Rgb 46 46 43
$chatBorder = New-Rgb 116 116 110
$chatLine = New-Rgb 74 74 70
$chatFore = New-Rgb 236 236 234
$chatSoft = New-Rgb 214 214 209
$chatMuted = New-Rgb 163 163 156
$chatAccent = New-Rgb 124 158 240
$chatLink = New-Rgb 156 184 255
$chatAmber = New-Rgb 242 184 120
$chatGreen = New-Rgb 92 192 138
$chatRed = New-Rgb 239 122 98
$chatFont = New-Object System.Drawing.Font("Segoe UI", 10.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$chatSmall = New-Object System.Drawing.Font("Segoe UI", 9, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$chatBold = New-Object System.Drawing.Font("Segoe UI Semibold", 10, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$chatHead = New-Object System.Drawing.Font("Segoe UI Semibold", 12, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$chatMono = New-Object System.Drawing.Font("Cascadia Mono", 9, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
if ($chatMono.Name -ne "Cascadia Mono") { $chatMono = New-Object System.Drawing.Font("Consolas", 9.5) }
$chatIcons = New-Object System.Drawing.Font("Segoe MDL2 Assets", 10)
$chatWidth = 344
$script:chatPrev = [IntPtr]::Zero
$script:chatFree = $null

function New-ChatLabel([string]$Text, [string]$Style = "text", [int]$Width = 0) {
  $l = New-Object System.Windows.Forms.Label
  $l.AutoSize = $true
  $l.MaximumSize = New-Object System.Drawing.Size $(if ($Width -gt 0) { $Width } else { $chatWidth }), 0
  $l.Text = $Text
  $l.UseMnemonic = $false
  $l.BackColor = [System.Drawing.Color]::Transparent
  switch ($Style) {
    "title" { $l.Font = $chatBold; $l.ForeColor = $chatFore }
    "head" { $l.Font = $chatHead; $l.ForeColor = $chatFore }
    "muted" { $l.Font = $chatSmall; $l.ForeColor = $chatMuted }
    "soft" { $l.Font = $chatFont; $l.ForeColor = $chatSoft }
    "mono" { $l.Font = $chatMono; $l.ForeColor = $chatSoft }
    "error" { $l.Font = $chatBold; $l.ForeColor = $chatFore }
    default { $l.Font = $chatFont; $l.ForeColor = $chatFore }
  }
  $l.Margin = New-Object System.Windows.Forms.Padding 0, 2, 0, 2
  return $l
}

# kind: primary (light fill), secondary (outlined), tertiary (text only), option (a full-width choice), icon, row.
function New-ChatButton([string]$Text, [string]$Kind = "secondary", [int]$Width = -1) {
  if ($script:ui) {
    $b = New-Object ReckonUi.Pill
    $b.Text = $Text
    $b.Font = $chatFont
    switch ($Kind) {
      "primary" { $b.Fill = $chatFore; $b.HoverFill = New-Rgb 255 255 255; $b.ForeColor = New-Rgb 22 22 21; $b.BorderWidth = 0; $b.Font = $chatBold }
      "tertiary" { $b.Fill = $chatBack; $b.HoverFill = $chatSecondary; $b.ForeColor = $chatSoft; $b.BorderWidth = 0; $b.Padding = New-Object System.Windows.Forms.Padding 8, 0, 8, 0 }
      "link" { $b.Fill = $chatBack; $b.HoverFill = $chatBack; $b.ForeColor = $chatLink; $b.BorderWidth = 0; $b.Link = $true; $b.Padding = New-Object System.Windows.Forms.Padding 4, 0, 4, 0; $b.Font = $chatSmall }
      "icon" { $b.Fill = $chatBack; $b.HoverFill = $chatSecondary; $b.ForeColor = $chatSoft; $b.BorderWidth = 0; $b.Font = $chatIcons; $b.Padding = New-Object System.Windows.Forms.Padding 0; $b.Radius = 8 }
      "option" { $b.Fill = $chatSurface; $b.HoverFill = New-Rgb 42 42 40; $b.ForeColor = $chatFore; $b.Left_ = $true; $b.Radius = 12 }
      "row" { $b.Fill = $chatBack; $b.HoverFill = $chatSurface; $b.ForeColor = $chatFore; $b.Left_ = $true; $b.BorderWidth = 0; $b.Padding = New-Object System.Windows.Forms.Padding 10, 0, 10, 0 }
      default { $b.Fill = $chatSecondary; $b.HoverFill = New-Rgb 58 58 54; $b.ForeColor = $chatFore; $b.Border = $chatBorder }
    }
    if ($Kind -eq "icon") { $b.Size = New-Object System.Drawing.Size 28, 28 }
    elseif ($Width -ge 0 -or $Kind -eq "option" -or $Kind -eq "row") { $b.Fit($(if ($Width -gt 0) { $Width } else { $chatWidth })) }
    else { $b.Fit(0) }
  } else {
    $b = New-Object System.Windows.Forms.Button
    $b.Text = $Text
    $b.Font = $(if ($Kind -eq "icon") { $chatIcons } else { $chatFont })
    $b.FlatStyle = "Flat"
    $b.UseMnemonic = $false
    $b.FlatAppearance.BorderColor = $chatBorder
    $b.FlatAppearance.BorderSize = $(if ($Kind -eq "secondary" -or $Kind -eq "option") { 1 } else { 0 })
    $b.BackColor = $(if ($Kind -eq "primary") { $chatFore } elseif ($Kind -eq "option") { $chatSurface } elseif ($Kind -eq "secondary") { $chatSecondary } else { $chatBack })
    $b.ForeColor = $(if ($Kind -eq "primary") { New-Rgb 22 22 21 } elseif ($Kind -eq "link") { $chatLink } else { $chatFore })
    $b.TextAlign = $(if ($Kind -eq "option" -or $Kind -eq "row") { "MiddleLeft" } else { "MiddleCenter" })
    if ($Kind -eq "icon") { $b.Size = New-Object System.Drawing.Size 28, 28 }
    elseif ($Kind -eq "option" -or $Kind -eq "row" -or $Width -gt 0) { $b.Width = $(if ($Width -gt 0) { $Width } else { $chatWidth }); $b.AutoSize = $true; $b.MaximumSize = New-Object System.Drawing.Size $b.Width, 0; $b.MinimumSize = New-Object System.Drawing.Size $b.Width, 32 }
    else { $b.AutoSize = $true; $b.MinimumSize = New-Object System.Drawing.Size 0, 32 }
  }
  $b.Margin = New-Object System.Windows.Forms.Padding 0, 2, 6, 2
  return $b
}

function Set-ChatSelected($Button, [bool]$On) {
  if ($script:ui) { $Button.Selected = $On; $Button.Fill = $(if ($On) { New-Rgb 33 38 52 } else { $chatSurface }); $Button.Invalidate() }
  else { $Button.FlatAppearance.BorderColor = $(if ($On) { $chatAccent } else { $chatBorder }); $Button.FlatAppearance.BorderSize = $(if ($On) { 2 } else { 1 }) }
}

function New-ChatSurface([string]$Kind = "card") {
  if ($script:ui) {
    $s = New-Object ReckonUi.Surface
    if ($Kind -eq "alert") { $s.Fill = New-Rgb 52 34 30; $s.Border = New-Rgb 160 88 74 }
    elseif ($Kind -eq "field") { $s.Fill = $chatSurface; $s.Border = $chatBorder; $s.Radius = 14 }
    else { $s.Fill = $chatSurface; $s.Border = $chatLine }
  } else {
    $s = New-Object System.Windows.Forms.Panel
    $s.BorderStyle = "FixedSingle"
  }
  $s.BackColor = $(if ($Kind -eq "alert") { New-Rgb 52 34 30 } else { $chatSurface })
  $s.Margin = New-Object System.Windows.Forms.Padding 0, 4, 0, 4
  return $s
}

# A vertical stack inside a surface (or the panel itself): auto height, fixed width.
function New-ChatStack([int]$Width, $Back) {
  $f = New-Object System.Windows.Forms.FlowLayoutPanel
  $f.FlowDirection = "TopDown"
  $f.WrapContents = $false
  $f.AutoSize = $true
  $f.AutoSizeMode = "GrowAndShrink"
  $f.Width = $Width
  $f.MinimumSize = New-Object System.Drawing.Size $Width, 0
  $f.MaximumSize = New-Object System.Drawing.Size $Width, 0
  $f.BackColor = $Back
  $f.Margin = New-Object System.Windows.Forms.Padding 0
  return $f
}

function Add-InSurface($Surface, $Stack) {
  $Stack.Location = New-Object System.Drawing.Point 12, 10
  $Surface.Controls.Add($Stack)
  $Surface.Size = New-Object System.Drawing.Size ($Stack.Width + 24), ($Stack.PreferredSize.Height + 20)
  $Stack.add_SizeChanged({ $this.Parent.Height = $this.Height + 20 })
}

function New-ChatRow {
  $r = New-Object System.Windows.Forms.FlowLayoutPanel
  $r.AutoSize = $true
  $r.AutoSizeMode = "GrowAndShrink"
  $r.WrapContents = $true
  $r.MaximumSize = New-Object System.Drawing.Size ($chatWidth + 8), 0
  $r.Margin = New-Object System.Windows.Forms.Padding 0, 6, 0, 2
  $r.BackColor = [System.Drawing.Color]::Transparent
  return $r
}

# A row whose last control sits at the right edge (Back/secondary on the left, the primary on the right).
function New-ChatActions($Left, $Right) {
  $t = New-Object System.Windows.Forms.TableLayoutPanel
  $t.ColumnCount = 2
  $t.RowCount = 1
  [void]$t.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle ([System.Windows.Forms.SizeType]::Percent), 100))
  [void]$t.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle ([System.Windows.Forms.SizeType]::AutoSize)))
  $t.Width = $chatWidth
  $t.AutoSize = $true
  $t.AutoSizeMode = "GrowAndShrink"
  $t.BackColor = $chatBack
  $t.Margin = New-Object System.Windows.Forms.Padding 0, 8, 0, 0
  $l = New-ChatRow
  $l.Margin = New-Object System.Windows.Forms.Padding 0
  foreach ($c in @($Left)) { if ($c) { $l.Controls.Add($c) } }
  $t.Controls.Add($l, 0, 0)
  if ($Right) { $Right.Margin = New-Object System.Windows.Forms.Padding 0, 2, 0, 2; $Right.Anchor = "Right"; $t.Controls.Add($Right, 1, 0) }
  return $t
}

# A text field in a rounded frame, with optional attach and send buttons.
function New-ChatComposer([string]$Placeholder, [string]$Text, [int]$Lines, [string]$SendLabel, [bool]$Attach) {
  $frame = New-ChatSurface "field"
  $t = New-Object System.Windows.Forms.TextBox
  $t.Multiline = $true
  $t.BorderStyle = "None"
  $t.BackColor = $chatSurface
  $t.ForeColor = $chatFore
  $t.Font = $chatFont
  $t.Text = $Text
  $t.AccessibleName = $Placeholder
  $t.ScrollBars = "None"
  $t.Location = New-Object System.Drawing.Point 12, $(if ($Lines -le 1) { 12 } else { 10 })
  $buttons = 0
  if ($Attach) { $buttons += 34 }
  if ($SendLabel) { $buttons += 36 }
  $t.Width = $chatWidth - 24 - $buttons
  $t.Height = [Math]::Max(1, $Lines) * 20
  # .NET Framework text boxes have no placeholder: a muted label sits on the empty field and goes away on typing.
  $hint = New-Object System.Windows.Forms.Label
  $hint.Text = $Placeholder
  $hint.UseMnemonic = $false
  $hint.AutoSize = $true
  $hint.Font = $chatFont
  $hint.ForeColor = $chatMuted
  $hint.BackColor = $chatSurface
  $hint.Location = New-Object System.Drawing.Point ($t.Left + 1), $t.Top
  $hint.Visible = -not $Text
  $hint.Tag = $t
  $hint.add_Click({ [void]$this.Tag.Focus() })
  $t.Tag = $hint
  $t.add_TextChanged({ $this.Tag.Visible = -not $this.Text })
  $frame.Controls.Add($hint)
  $frame.Controls.Add($t)
  $hint.BringToFront()
  $frame.Size = New-Object System.Drawing.Size $chatWidth, ([Math]::Max(44, $t.Height + 20))
  $x = $chatWidth - 6
  if ($SendLabel) {
    $send = New-ChatButton ([string][char]0xE724) "icon"
    if ($script:ui) { $send.Fill = $chatFore; $send.HoverFill = New-Rgb 255 255 255; $send.ForeColor = New-Rgb 22 22 21 } else { $send.BackColor = $chatFore; $send.ForeColor = New-Rgb 22 22 21 }
    $send.Size = New-Object System.Drawing.Size 32, 32
    $send.AccessibleName = $SendLabel
    $x -= 32
    $send.Location = New-Object System.Drawing.Point $x, ($frame.Height - 38)
    $send.Anchor = "Bottom, Right"
    $frame.Controls.Add($send)
    $frame.Tag = @{ box = $t; send = $send }
    $script:deskTip.SetToolTip($send, $SendLabel)
  } else { $frame.Tag = @{ box = $t; send = $null } }
  if ($Attach) {
    $clip = New-ChatButton ([string][char]0xE723) "icon"
    $clip.Size = New-Object System.Drawing.Size 32, 32
    $clip.AccessibleName = "Attach files"
    $x -= 34
    $clip.Location = New-Object System.Drawing.Point $x, ($frame.Height - 38)
    $clip.Anchor = "Bottom, Right"
    $clip.add_Click({
      $d = New-Object System.Windows.Forms.OpenFileDialog
      $d.Multiselect = $true
      $d.Title = "Files for Reckon"
      if ([string]$d.ShowDialog() -eq "OK") { Send-Drop @($d.FileNames) }
    })
    $frame.Controls.Add($clip)
    $script:deskTip.SetToolTip($clip, "Attach files (or paste an image with Ctrl+V)")
  }
  $t.add_GotFocus({ if ($script:ui) { $this.Parent.Border = $chatLink; $this.Parent.BorderWidth = 2; $this.Parent.Invalidate() } })
  $t.add_LostFocus({ if ($script:ui) { $this.Parent.Border = $chatBorder; $this.Parent.BorderWidth = 1; $this.Parent.Invalidate() } })
  # Ctrl+V with an image on the clipboard attaches it as a dropped file.
  $t.add_KeyDown({ param($s, $e)
    if ($e.Control -and $e.KeyCode -eq "V" -and [System.Windows.Forms.Clipboard]::ContainsImage()) {
      $e.SuppressKeyPress = $true
      $img = [System.Windows.Forms.Clipboard]::GetImage()
      $file = Join-Path ([System.IO.Path]::GetTempPath()) ("reckon-paste-" + [DateTime]::Now.ToString("HHmmss") + ".png")
      try { $img.Save($file, [System.Drawing.Imaging.ImageFormat]::Png); Send-Drop @($file) } finally { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }
    }
  })
  return $frame
}

# The panel sits by the pet on the side with room; without a desktop pet it stays where it was dragged, or by the tray.
function Set-ChatPlace {
  $f = $script:chat
  if (-not $f) { return }
  $w = $f.Width
  $h = $f.Height
  if ($script:desk) {
    $area = [System.Windows.Forms.Screen]::FromControl($script:desk).WorkingArea
    $d = $script:desk
    $left = $(if ($d.Left + $d.Width / 2 -lt $area.Left + $area.Width / 2) { $d.Left } else { $d.Right - $w })
    $top = $(if ($d.Top - $h - 8 -ge $area.Top) { $d.Top - $h - 8 } elseif ($d.Bottom + 8 + $h -le $area.Bottom) { $d.Bottom + 8 } else { $area.Bottom - $h })
  } elseif ($script:chatFree) {
    $area = [System.Windows.Forms.Screen]::FromPoint($script:chatFree).WorkingArea
    $left = $script:chatFree.X
    $top = $script:chatFree.Y
  } else {
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $left = $area.Right - $w - 16
    $top = $area.Bottom - $h - 16
  }
  $f.Left = [int][Math]::Max($area.Left, [Math]::Min($area.Right - $w, $left))
  $f.Top = [int][Math]::Max($area.Top, [Math]::Min($area.Bottom - $h, $top))
  if (-not $script:ui) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $r = 16
    $path.AddArc(0, 0, $r, $r, 180, 90); $path.AddArc($w - $r, 0, $r, $r, 270, 90); $path.AddArc($w - $r, $h - $r, $r, $r, 0, 90); $path.AddArc(0, $h - $r, $r, $r, 90, 90); $path.CloseFigure()
    $f.Region = New-Object System.Drawing.Region $path
  }
}

# Dragging the handle moves the pet and the panel together (or the panel alone when there is no desktop pet).
$script:chatDrag = $null
function Start-ChatDrag {
  $p = [System.Windows.Forms.Cursor]::Position
  $script:chatDrag = @{ X = $p.X; Y = $p.Y; L = $(if ($script:desk) { $script:desk.Left } else { $script:chat.Left }); T = $(if ($script:desk) { $script:desk.Top } else { $script:chat.Top }) }
}
function Move-ChatDrag {
  if (-not $script:chatDrag) { return }
  $p = [System.Windows.Forms.Cursor]::Position
  $x = $script:chatDrag.L + $p.X - $script:chatDrag.X
  $y = $script:chatDrag.T + $p.Y - $script:chatDrag.Y
  if ($script:desk) { Set-DeskPlace $x $y } else { $script:chatFree = New-Object System.Drawing.Point $x, $y }
  Set-ChatPlace
}
function Stop-ChatDrag {
  if (-not $script:chatDrag) { return }
  $script:chatDrag = $null
  if ($script:desk) { Save-DeskPlace }
}

function Close-Chat([bool]$Force = $false) {
  if (-not $script:chat) { return }
  # While the service works for the panel it only hides: the result comes back to it, and a bubble says so.
  if (-not $Force -and $script:qc -and $script:qc.job) { $script:chat.Hide(); Restore-ChatFocus; return }
  $script:chat.Close()
  Restore-ChatFocus
}
function Restore-ChatFocus {
  if ($script:ui -and $script:chatPrev -ne [IntPtr]::Zero) { [void][ReckonUi.Native]::SetForegroundWindow($script:chatPrev) }
  $script:chatPrev = [IntPtr]::Zero
}

# -- background calls: the panel keeps drawing while the service reads a drop or writes questions and the card ---
$chatJobScript = {
  param($Dir, $Path, $Json, $Timeout)
  try {
    $info = Get-Content -Raw -Encoding UTF8 (Join-Path $Dir "serve.json") | ConvertFrom-Json
    $secret = (Get-Content -Raw -Encoding UTF8 (Join-Path $Dir "token")).Trim()
    $svc = @{ Port = [int]$info.port; Secret = $secret }
  } catch { return @{ ok = $false; data = $null; error = "The service is not running." } }
  try {
    $data = Invoke-RestMethod -Method POST -Uri ("http://127.0.0.1:{0}{1}" -f $svc.Port, $Path) -Headers @{ Authorization = ("Bearer " + $svc.Secret); "X-Reckon-Client" = "tray" } -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($Json)) -TimeoutSec $Timeout -UseBasicParsing
    return @{ ok = $true; data = $data; error = "" }
  } catch {
    $why = "The service did not answer."
    try { $why = [string](($_.ErrorDetails.Message | ConvertFrom-Json).error) } catch { }
    if (-not $why) { $why = [string]$_.Exception.Message }
    return @{ ok = $false; data = $null; error = $why }
  }
}

# Starts a call; $Done names what to do with the result: "drop", "refine" or "start".
function Start-ChatJob([string]$Path, $Body, [int]$Timeout, [string]$Done, $Busy) {
  $c = $script:qc
  $ps = [PowerShell]::Create()
  [void]$ps.AddScript($chatJobScript).AddArgument($serveDir).AddArgument($Path).AddArgument(($Body | ConvertTo-Json -Compress -Depth 8)).AddArgument($Timeout)
  $c.job = @{ ps = $ps; handle = $ps.BeginInvoke(); done = $Done; started = Get-Date }
  $c.busy = ConvertTo-ChatBusy $Busy
  $c.step = "busy"
  Show-ChatPanel
}

function Stop-ChatJob {
  $c = $script:qc
  if (-not $c -or -not $c.job) { return }
  try { [void]$c.job.ps.BeginStop($null, $null) } catch { }
  $c.job = $null
}

$chatJobTimer = New-Object System.Windows.Forms.Timer
$chatJobTimer.Interval = 250
$chatJobTimer.add_Tick({
  $c = $script:qc
  if (-not $c -or -not $c.job) { return }
  if (-not $c.job.handle.IsCompleted) {
    if ($c.elapsed) { $c.elapsed.Text = ("{0} s" -f [int]((Get-Date) - $c.job.started).TotalSeconds) }
    return
  }
  $job = $c.job
  $c.job = $null
  $r = @{ ok = $false; data = $null; error = "The call ended without an answer." }
  try { $out = $job.ps.EndInvoke($job.handle); if ($out.Count) { $r = $out[0] } } catch { }
  try { $job.ps.Dispose() } catch { }
  switch ($job.done) {
    "drop" { Complete-Drop $r }
    "refine" { Complete-Refine $r }
    "start" { Complete-Start $r }
  }
  if ($script:chat -and -not $script:chat.Visible) {
    if ($c.step -eq "card") { Show-PetBubble "The task card is ready: click the pet" }
    elseif ($c.step -eq "question") { Show-PetBubble "Reckon has a question: click the pet" }
    elseif ($c.step -eq "actions") { Show-PetBubble "The files are read: click the pet" }
    elseif ($c.step -eq "error") { Show-PetBubble "Reckon could not prepare the task" }
  }
})
$chatJobTimer.Start()

# -- the flows --------------------------------------------------------------------------------------------------
# A property of a service object, or $null when the service did not send it (StrictMode forbids reading it).
function Get-ChatProp($Object, [string]$Name) {
  if ($null -eq $Object) { return $null }
  if ($Object -is [System.Collections.IDictionary]) { return $Object[$Name] }
  $p = $Object.PSObject.Properties[$Name]
  if ($p) { return $p.Value }
  return $null
}

# StrictMode refuses a missing member of a hashtable as well as of an object, so everything the panel reads from the
# service (and its own step records) is first copied into a hashtable that has every key it will read.
function ConvertTo-ChatQuestion($Q) {
  $opts = @()
  foreach ($o in @(Get-ChatProp $Q "options")) { if ($null -eq $o) { continue }; if ($o -is [string]) { $opts += $o } else { $l = Get-ChatProp $o "label"; if ($l) { $opts += [string]$l } } }
  return @{ id = [string](Get-ChatProp $Q "id"); question = [string](Get-ChatProp $Q "question"); why = [string](Get-ChatProp $Q "why"); suggested = [string](Get-ChatProp $Q "suggested"); options = $opts; jobId = [string](Get-ChatProp $Q "jobId"); questionId = [string](Get-ChatProp $Q "questionId"); brief = [string](Get-ChatProp $Q "brief"); title = [string](Get-ChatProp $Q "title") }
}
function ConvertTo-ChatJob($J) {
  $brief = Get-ChatProp $J "brief"
  $text = $(if ($brief -is [string]) { $brief } else { [string](Get-ChatProp $brief "text") })
  return @{ id = [string](Get-ChatProp $J "id"); title = $(if (Get-ChatProp $J "title") { [string](Get-ChatProp $J "title") } else { $text }) }
}
function ConvertTo-ChatRefine($R) {
  $sum = Get-ChatProp $R "summary"
  $summary = $null
  if ($sum) {
    $changes = @(foreach ($ch in @(Get-ChatProp $sum "changes")) { if ($ch) { @{ path = [string](Get-ChatProp $ch "path"); create = [bool](Get-ChatProp $ch "create") } } })
    $summary = @{ title = [string](Get-ChatProp $sum "title"); steps = @(Get-ChatProp $sum "steps" | Where-Object { $_ }); changes = $changes; keeps = @(Get-ChatProp $sum "keeps" | Where-Object { $_ }); checks = @(Get-ChatProp $sum "checks" | Where-Object { $_ }) }
  }
  $qs = @(foreach ($q in @(Get-ChatProp $R "questions")) { if ($q) { ConvertTo-ChatQuestion $q } })
  return @{ status = [string](Get-ChatProp $R "status"); reason = [string](Get-ChatProp $R "reason"); questions = $qs; text = [string](Get-ChatProp $R "text"); write = [bool](Get-ChatProp $R "write"); until = [string](Get-ChatProp $R "until"); method = [string](Get-ChatProp $R "method"); forbidden = @(Get-ChatProp $R "forbidden" | Where-Object { $_ }); contract = (Get-ChatProp $R "contract"); assumptions = @(Get-ChatProp $R "assumptions" | Where-Object { $_ }); summary = $summary }
}
function New-ChatError([string]$Reason) { return (ConvertTo-ChatRefine @{ status = "error"; reason = $Reason }) }
function ConvertTo-ChatDrop($D) {
  $files = @(foreach ($f in @(Get-ChatProp $D "files")) { if ($f) { @{ path = [string](Get-ChatProp $f "path") } } })
  $skipped = @(foreach ($x in @(Get-ChatProp $D "skipped")) { if ($x) { @{ path = [string](Get-ChatProp $x "path"); reason = [string](Get-ChatProp $x "reason") } } })
  $sugg = @(foreach ($x in @(Get-ChatProp $D "suggestions")) { if ($x) { @{ title = [string](Get-ChatProp $x "title"); prompt = [string](Get-ChatProp $x "prompt"); paths = @(Get-ChatProp $x "paths" | Where-Object { $_ }) } } })
  return @{ dropId = [string](Get-ChatProp $D "dropId"); files = $files; skipped = $skipped; suggestions = $sugg; fallback = [bool](Get-ChatProp $D "fallback"); reason = [string](Get-ChatProp $D "reason") }
}
function ConvertTo-ChatBusy($B) {
  return @{ title = [string](Get-ChatProp $B "title"); steps = @(Get-ChatProp $B "steps"); back = $(if (Get-ChatProp $B "back") { [string](Get-ChatProp $B "back") } else { "home" }); files = @(Get-ChatProp $B "files" | Where-Object { $_ }) }
}

# One plain line from Markdown (a result headline): no markup, at most $Max characters.
function Get-PlainLine([string]$Text, [int]$Max = 140) {
  $s = ""
  $fenced = $false
  foreach ($raw in (($Text -replace "`r", "") -split "`n")) {
    $l = $raw.Trim()
    if ($l -match '^(```|~~~)') { $fenced = -not $fenced; continue }
    if ($fenced -or -not $l -or $l -match '^([-*_]{3,}|\|?\s*:?-{2,})') { continue }
    $s = $l
    break
  }
  $s = $s -replace '^#{1,6}\s+', '' -replace '^>\s?', '' -replace '^([-*+]|\d+[.)])\s+', ''
  $s = $s -replace '\[([^\]]+)\]\([^)]*\)', '$1' -replace '(\*\*|__|`+)', '' -replace '\s*\|\s*', ' - ' -replace '\s+', ' '
  $s = $s.Trim()
  if ($s.Length -gt $Max) { return $s.Substring(0, $Max - 3) + "..." }
  return $s
}

function Get-ChatName([string]$Text, [int]$Max = 42) {
  $one = ($Text -replace "\s+", " ").Trim()
  if ($one.Length -gt $Max) { return $one.Substring(0, $Max - 3) + "..." }
  return $one
}

function Invoke-ChatRefine([string]$Text) {
  $c = $script:qc
  $Text = $Text.Trim()
  if (-not $Text) { return }
  $c.draft = $Text
  $c.refine = ConvertTo-ChatRefine @{}
  $c.qi = 0
  $c.qlist = @()
  $c.folds = @{}
  $c.answers = @{}
  $body = @{ text = $Text; workspace = [string]$c.workspace }
  if ($c.drop) { $body.dropId = [string]$c.drop.dropId }
  $steps = @(@("Read your task", "done"), @("Reckon looks at the project and asks what it needs to know", "now"), @("Questions or the task card", "todo"))
  if ($c.drop) { $steps = @(, @(("Read your task and " + @($c.drop.files).Count + " dropped file(s)"), "done")) + $steps[1..2] }
  Start-ChatJob "/api/refine" $body 300 "refine" @{ title = "Preparing the task"; steps = $steps; back = "home" }
}

function Submit-ChatAnswers {
  $c = $script:qc
  $answers = @()
  foreach ($q in @($c.refine.questions)) {
    $a = [string]$c.answers[[string]$q.id]
    if (-not $a.Trim()) { $a = $(if ($q.suggested) { [string]$q.suggested } else { "No preference: decide what is reasonable" }) }
    $answers += @{ id = [string]$q.id; question = [string]$q.question; answer = $a }
  }
  $body = @{ text = [string]$c.draft; workspace = [string]$c.workspace; answers = $answers }
  if ($c.drop) { $body.dropId = [string]$c.drop.dropId }
  Start-ChatJob "/api/refine" $body 300 "refine" @{ title = "Writing the task card"; steps = @(@("Got your " + $answers.Count + " answer(s)", "done"), @("Reckon writes the card: what changes and how it is checked", "now"), @("The card, for you to read", "todo")); back = "question" }
}

function Complete-Refine($R) {
  $c = $script:qc
  if (-not $R.ok) { $c.refine = New-ChatError ([string]$R.error); $c.step = "error"; Show-ChatPanel; return }
  $c.refine = ConvertTo-ChatRefine $R.data
  $st = [string]$c.refine.status
  if ($st -eq "questions" -and @($c.refine.questions).Count) {
    $c.step = "question"
    $c.qi = 0
    $c.qlist = @($c.refine.questions)
    $c.answers = @{}
    foreach ($q in @($c.refine.questions)) { $c.answers[[string]$q.id] = [string]$q.suggested }
  } elseif ($st -eq "ready") { $c.step = "card"; $c.full = $false }
  else { $c.step = "error" }
  Show-ChatPanel
}

function Start-ChatTask([bool]$Own) {
  $c = $script:qc
  $body = @{ workspace = [string]$c.workspace }
  if ($Own) {
    $text = [string]$c.ownText
    if (-not $text.Trim()) { return }
    $body.text = $text.Trim()
    $body.card = @{ text = $text.Trim(); write = [bool]$c.ownWrite; until = [string]$c.ownUntil }
  } else {
    $rf = $c.refine
    $body.text = [string]$rf.text
    $body.card = @{ text = [string]$rf.text; write = [bool]$rf.write; until = [string]$rf.until; method = [string]$rf.method; forbidden = @($rf.forbidden); contract = $rf.contract }
  }
  if ($c.drop) { $body.dropId = [string]$c.drop.dropId }
  $c.startedTitle = $(if (-not $Own -and $c.refine.summary -and $c.refine.summary.title) { [string]$c.refine.summary.title } else { Get-ChatName $body.text 60 })
  Start-ChatJob "/api/tasks" $body 30 "start" @{ title = "Starting the task"; steps = @(, @("Sending the card to the service", "now")); back = $c.step }
}

function Complete-Start($R) {
  $c = $script:qc
  if (-not $R.ok) { $c.refine = New-ChatError ([string]$R.error); $c.step = "error"; Show-ChatPanel; return }
  $script:deskSince = Get-Date
  $title = [string]$c.startedTitle
  Close-Chat $true
  Show-StartedNote $title ([string]$R.data.taskId)
}

function Send-Drop($Paths) {
  $files = New-Object System.Collections.ArrayList
  $skipped = New-Object System.Collections.ArrayList
  foreach ($p in $Paths) { Add-DropFiles ([string]$p) (Split-Path -Leaf ([string]$p)) 0 $files $skipped }
  if ($files.Count -eq 0) { Show-PetBubble "Nothing in the drop can be read"; return }
  if (-not $script:chat -or -not $script:qc -or $script:qc.job) { Show-QuickChat $null $true }
  $c = $script:qc
  if (-not $c) { return }
  if (-not $script:chat.Visible) { $script:chat.Show() }
  $c.drop = $null
  $c.localSkipped = @($skipped)
  $images = @($files | Where-Object { [string]$_.path -match "\.(png|jpe?g|gif|webp|bmp)$" }).Count
  $text = $files.Count - $images
  $steps = @(, @(("Sent " + $files.Count + " file(s)" + $(if ($skipped.Count) { ", left out " + $skipped.Count } else { "" })), "done"))
  if ($images) { $steps += , @(("Reckon reads " + $text + " text file(s) and describes " + $images + " image(s)"), "now") } else { $steps += , @(("Reckon reads " + $text + " file(s)"), "now") }
  $steps += , @("Suggestions: what to do with them", "todo")
  Start-ChatJob "/api/drop" @{ files = @($files) } 240 "drop" @{ title = "Reading the drop"; steps = $steps; back = "home"; files = @($files | ForEach-Object { [string]$_.path }) }
}

function Complete-Drop($R) {
  $c = $script:qc
  if (-not $R.ok) { $c.refine = New-ChatError ([string]$R.error); $c.step = "error"; Show-ChatPanel; return }
  $c.drop = ConvertTo-ChatDrop $R.data
  $c.step = "actions"
  Show-ChatPanel
}

function Send-ChatSteer([string]$JobId, [string]$Text, [string]$Done) {
  if (-not $Text.Trim()) { return }
  $r = Send-ServeJson ("/api/jobs/" + $JobId + "/steer") @{ text = $Text.Trim() }
  if ($r.ok) { $script:deskSince = Get-Date; Close-Chat $true; Show-PetBubble $Done }
  else { $script:qc.notice = $r.error; Show-ChatPanel }
}

# -- drawing ------------------------------------------------------------------------------------------------------
function Add-ChatHeader($Flow, [string]$Title, [string]$Sub, [string]$Back, $Extra) {
  $c = $script:qc
  $t = New-Object System.Windows.Forms.TableLayoutPanel
  $t.ColumnCount = 5
  $t.RowCount = 1
  foreach ($s in @("AutoSize", "AutoSize", "Percent", "AutoSize", "AutoSize")) {
    $style = $(if ($s -eq "Percent") { New-Object System.Windows.Forms.ColumnStyle ([System.Windows.Forms.SizeType]::Percent), 100 } else { New-Object System.Windows.Forms.ColumnStyle ([System.Windows.Forms.SizeType]::AutoSize) })
    [void]$t.ColumnStyles.Add($style)
  }
  $t.Width = $chatWidth
  $t.Height = 32
  $t.BackColor = $chatBack
  $t.Margin = New-Object System.Windows.Forms.Padding 0, 0, 0, 4
  $grip = New-Object System.Windows.Forms.Label
  $grip.Text = [string][char]0xE76F
  $grip.Font = $chatIcons
  $grip.ForeColor = $chatMuted
  $grip.AutoSize = $false
  $grip.Size = New-Object System.Drawing.Size 22, 28
  $grip.TextAlign = "MiddleCenter"
  $grip.Cursor = [System.Windows.Forms.Cursors]::SizeAll
  $grip.AccessibleName = "Move the pet and the panel"
  $script:deskTip.SetToolTip($grip, "Drag to move")
  $grip.add_MouseDown({ param($s, $e) if ($e.Button -eq "Left") { Start-ChatDrag } })
  $grip.add_MouseMove({ Move-ChatDrag })
  $grip.add_MouseUp({ Stop-ChatDrag })
  $t.Controls.Add($grip, 0, 0)
  if ($Back) {
    $b = New-ChatButton ([string][char]0xE72B) "icon"
    $b.AccessibleName = "Back"
    $b.Tag = $Back
    $b.add_Click({ Step-ChatBack })
    $script:deskTip.SetToolTip($b, "Back (Esc)")
    $t.Controls.Add($b, 1, 0)
  }
  $titles = New-Object System.Windows.Forms.FlowLayoutPanel
  $titles.AutoSize = $true
  $titles.WrapContents = $false
  $titles.BackColor = $chatBack
  $titles.Margin = New-Object System.Windows.Forms.Padding 2, 5, 0, 0
  $titles.Cursor = [System.Windows.Forms.Cursors]::SizeAll
  $titles.add_MouseDown({ param($s, $e) if ($e.Button -eq "Left") { Start-ChatDrag } })
  $titles.add_MouseMove({ Move-ChatDrag })
  $titles.add_MouseUp({ Stop-ChatDrag })
  $tl = New-ChatLabel (Get-ChatName $Title 34) "title"
  $tl.Margin = New-Object System.Windows.Forms.Padding 0
  $titles.Controls.Add($tl)
  if ($Sub) { $sl = New-ChatLabel $Sub "muted"; $sl.Margin = New-Object System.Windows.Forms.Padding 6, 2, 0, 0; $titles.Controls.Add($sl) }
  $t.Controls.Add($titles, 2, 0)
  if ($Extra) { $t.Controls.Add($Extra, 3, 0) }
  $x = New-ChatButton ([string][char]0xE711) "icon"
  $x.AccessibleName = "Close Quick Chat"
  $x.add_Click({ Close-Chat })
  $script:deskTip.SetToolTip($x, "Close (Esc)")
  $t.Controls.Add($x, 4, 0)
  $Flow.Controls.Add($t)
}

function Step-ChatBack {
  $c = $script:qc
  if (-not $c) { return }
  switch ($c.step) {
    "busy" { Stop-ChatJob; $c.step = $(if ($c.busy -and $c.busy.back -and $c.busy.back -ne "busy") { [string]$c.busy.back } else { "home" }); if ($c.step -eq "question" -and -not $c.refine.questions) { $c.step = "home" } }
    "question" { if ($c.qi -gt 0) { $c.qi-- } else { $c.step = $(if ($c.drop) { "actions" } else { "home" }) } }
    "card" {
      if ($c.answers.Count -and $c.qlist -and @($c.qlist).Count) { $c.refine = ConvertTo-ChatRefine @{ status = "questions"; questions = @($c.qlist) }; $c.qi = @($c.qlist).Count - 1; $c.step = "question" }
      else { $c.step = $(if ($c.drop) { "actions" } else { "home" }) }
    }
    "own" { $c.step = $(if ($c.refine -and [string]$c.refine.status -eq "ready") { "card" } else { "home" }) }
    "actions" { $c.step = "home" }
    "error" { $c.step = $(if ($c.drop) { "actions" } else { "home" }) }
    "home" { Close-Chat; return }
    default { $c.step = "home" }
  }
  Show-ChatPanel
}

function Add-ChatStep($Stack, [string]$Text, [string]$State) {
  $row = New-ChatRow
  $row.WrapContents = $false
  $row.Margin = New-Object System.Windows.Forms.Padding 0, 2, 0, 2
  $row.BackColor = $chatSurface
  if ($State -eq "now" -and $script:ui) { $sp = New-Object ReckonUi.Spinner; $sp.BackColor = $chatSurface; $sp.Margin = New-Object System.Windows.Forms.Padding 0, 3, 8, 0; $row.Controls.Add($sp) }
  else {
    $icon = New-ChatLabel $(if ($State -eq "done") { [string][char]0xE73E } elseif ($State -eq "now") { [string][char]0xE916 } else { [string][char]0xEA3A }) "text"
    $icon.Font = $chatIcons
    $icon.ForeColor = $(if ($State -eq "done") { $chatGreen } elseif ($State -eq "now") { $chatAccent } else { $chatMuted })
    $icon.Margin = New-Object System.Windows.Forms.Padding 0, 3, 8, 0
    $row.Controls.Add($icon)
  }
  $word = $(if ($State -eq "done") { "Done: " } elseif ($State -eq "now") { "Now: " } else { "Next: " })
  $l = New-ChatLabel $Text $(if ($State -eq "todo") { "muted" } else { "text" }) ($chatWidth - 60)
  $l.AccessibleName = $word + $Text
  $row.Controls.Add($l)
  $Stack.Controls.Add($row)
}

function Show-ChatPanel {
  $c = $script:qc
  if (-not $c) { return }
  $flow = $c.flow
  $flow.SuspendLayout()
  foreach ($old in @($flow.Controls)) { $old.Dispose() }
  $flow.Controls.Clear()
  $c.box = $null
  $c.focus = $null
  $c.options = @()
  $c.elapsed = $null
  switch ($c.step) {
    "busy" { Show-ChatBusy $flow }
    "actions" { Show-ChatActions $flow }
    "question" { Show-ChatQuestion $flow }
    "card" { Show-ChatCard $flow }
    "own" { Show-ChatOwn $flow }
    "error" { Show-ChatError $flow }
    "answer" { Show-ChatAnswer $flow }
    "steer" { Show-ChatSteer $flow }
    default { Show-ChatHome $flow }
  }
  if ($c.notice) {
    $n = New-ChatLabel ([string]$c.notice) "muted"
    $n.ForeColor = $chatRed
    $flow.Controls.Add($n)
    $c.notice = ""
  }
  $flow.ResumeLayout()
  $max = [int]([System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position).WorkingArea.Height * 0.7)
  $flow.MaximumSize = New-Object System.Drawing.Size ($chatWidth + 32), $max
  $flow.AutoScroll = $flow.PreferredSize.Height -gt $max
  Set-ChatPlace
  if ($c.form.Visible) {
    if ($c.focus -and $c.focus.Parent) { [void]$c.focus.Focus() }
    elseif ($c.box -and $c.box.Parent) { [void]$c.box.Focus() }
  }
}

function Show-ChatHome($Flow) {
  $c = $script:qc
  $extra = $null
  if (@($c.workspaces).Count) {
    $name = Split-Path -Leaf ([string]$c.workspace)
    $extra = New-ChatButton ("Project: " + $name + "  " + [char]0x25BE) "tertiary"
    if ($script:ui) { $extra.Font = $chatSmall; $extra.Fit(0) }
    $extra.AccessibleName = "Project: " + $name + ", change project"
    $script:deskTip.SetToolTip($extra, [string]$c.workspace)
    if (@($c.workspaces).Count -gt 1) {
      $m = New-Object System.Windows.Forms.ContextMenuStrip
      foreach ($w in @($c.workspaces)) { $it = $m.Items.Add([string]$w); $it.Tag = [string]$w; $it.add_Click({ $script:qc.workspace = [string]$this.Tag; Show-ChatPanel }) }
      $extra.Tag = $m
      $extra.add_Click({ $this.Tag.Show($this, (New-Object System.Drawing.Point 0, $this.Height)) })
    } else { $extra.Enabled = $true }
  }
  Add-ChatHeader $Flow "Reckon" "" "" $extra
  $needs = @($c.questions).Count
  $ready = $(if ($script:deskState) { [int]$script:deskState.unread } else { 0 })
  $total = $needs + @($c.running).Count + $(if ($ready -gt 0) { 1 } else { 0 })
  if ($total) {
    $Flow.Controls.Add((New-ChatLabel ("Activity" + $(if ($needs) { " - " + $needs + " need" + $(if ($needs -eq 1) { "s" } else { "" }) + " you" } else { "" })) "muted"))
    $rows = 0
    foreach ($q in @($c.questions)) {
      if ($rows -ge 4) { break }
      $b = New-ChatButton ((Get-ChatName $(if ($q.brief) { [string]$q.brief } else { [string]$q.title }) 44) + "`n" + "Needs your answer: " + (Get-ChatName ([string]$q.question) 40)) "row"
      if ($script:ui) { $b.Fill = New-Rgb 48 39 28; $b.HoverFill = New-Rgb 60 47 32 } else { $b.BackColor = New-Rgb 48 39 28 }
      $b.Tag = $q
      $b.add_Click({ $script:qc.target = $this.Tag; $script:qc.step = "answer"; $script:qc.pick = [string]$this.Tag.suggested; Show-ChatPanel })
      $Flow.Controls.Add($b); $rows++
    }
    foreach ($j in @($c.running)) {
      if ($rows -ge 4) { break }
      $b = New-ChatButton ((Get-ChatName $(if ($j.title) { [string]$j.title } else { [string]$j.id }) 44) + "`n" + "Running - open to send a note or stop it") "row"
      $b.Tag = $j
      $b.add_Click({ $script:qc.target = $this.Tag; $script:qc.step = "steer"; Show-ChatPanel })
      $Flow.Controls.Add($b); $rows++
    }
    if ($ready -gt 0 -and $rows -lt 4) {
      $said = $(if ($script:deskState -and [string]$script:deskState.label) { Get-PlainLine ([string]$script:deskState.label) 90 } else { [string]$ready + " result(s) you have not looked at" })
      $b = New-ChatButton ("Ready to review`n" + $said) "row"
      $b.add_Click({ if ($script:deskJob) { Open-Dashboard ("#/jobs/" + $script:deskJob) } else { Open-Dashboard "#/jobs" }; Close-Chat $true })
      $Flow.Controls.Add($b)
    }
    $more = New-ChatButton "Show all jobs" "link"
    $more.add_Click({ Open-Dashboard "#/jobs"; Close-Chat $true })
    $Flow.Controls.Add($more)
  }
  if (@($c.workspaces).Count -eq 0) {
    $Flow.Controls.Add((New-ChatLabel "No project is allowed yet. Add one on the dashboard's Setup page." "soft"))
    $go = New-ChatButton "Open Setup" "primary"
    $go.add_Click({ Open-Dashboard "#/setup"; Close-Chat $true })
    $Flow.Controls.Add($go)
    return
  }
  $Flow.Controls.Add((New-ChatLabel "New task" "title"))
  $comp = New-ChatComposer "Ask Reckon to do something..." ([string]$c.draft) 3 "Prepare the task (Enter)" $true
  $box = $comp.Tag.box
  $box.add_TextChanged({ $script:qc.draft = $this.Text })
  $box.add_KeyDown({ param($s, $e)
    if ($e.KeyCode -eq "Enter" -and $e.Control) { $e.SuppressKeyPress = $true; Open-ChatOwn $this.Text; return }
    if ($e.KeyCode -eq "Enter" -and -not $e.Shift) { $e.SuppressKeyPress = $true; Invoke-ChatRefine $this.Text }
  })
  $comp.Tag.send.add_Click({ Invoke-ChatRefine $script:qc.draft })
  $Flow.Controls.Add($comp)
  $Flow.Controls.Add((New-ChatLabel "Enter: questions, then a card - Ctrl+Enter: write the card yourself - Shift+Enter: new line - drop files on the pet or paste an image" "muted"))
  $c.box = $box
}

function Show-ChatBusy($Flow) {
  $c = $script:qc
  $b = $c.busy
  Add-ChatHeader $Flow ([string]$b.title) "" "busy" $null
  if ($b.files) {
    $chips = New-ChatRow
    foreach ($f in @($b.files | Select-Object -First 6)) { $l = New-ChatLabel ([string]$f) "mono"; $l.Margin = New-Object System.Windows.Forms.Padding 0, 0, 12, 0; $chips.Controls.Add($l) }
    $Flow.Controls.Add($chips)
  }
  $s = New-ChatSurface "card"
  $stack = New-ChatStack ($chatWidth - 24) $chatSurface
  foreach ($st in @($b.steps)) { Add-ChatStep $stack ([string]$st[0]) ([string]$st[1]) }
  $foot = New-ChatRow
  $foot.BackColor = $chatSurface
  $el = New-ChatLabel "0 s" "muted"
  $foot.Controls.Add($el)
  $foot.Controls.Add((New-ChatLabel " - usually under a minute; close the panel and the pet keeps waiting" "muted"))
  $stack.Controls.Add($foot)
  Add-InSurface $s $stack
  $Flow.Controls.Add($s)
  $c.elapsed = $el
  $cancel = New-ChatButton "Cancel"
  $cancel.add_Click({ Step-ChatBack })
  $Flow.Controls.Add((New-ChatActions @($cancel) $null))
  $c.focus = $cancel
}

function Get-DropRole([string]$Path) {
  if ($Path -match "\.(png|jpe?g|gif|webp|bmp)$") { return "Picture" }
  if ($Path -match "\.(md|txt|rst|adoc|docx?|pdf)$") { return "Text" }
  return "Code"
}

function Show-ChatActions($Flow) {
  $c = $script:qc
  $d = $c.drop
  Add-ChatHeader $Flow "What should I do with these files?" "" "home" $null
  $s = New-ChatSurface "card"
  $stack = New-ChatStack ($chatWidth - 24) $chatSurface
  $groups = [ordered]@{}
  foreach ($f in @($d.files)) { $role = Get-DropRole ([string]$f.path); if (-not $groups.Contains($role)) { $groups[$role] = @() }; $groups[$role] += [string]$f.path }
  foreach ($k in $groups.Keys) { $stack.Controls.Add((New-ChatLabel ($k + ": " + (($groups[$k] | Select-Object -First 4) -join ", ") + $(if ($groups[$k].Count -gt 4) { " and " + ($groups[$k].Count - 4) + " more" } else { "" })) "soft" ($chatWidth - 24))) }
  $left = @($c.localSkipped) + @($d.skipped)
  if ($left.Count) { $stack.Controls.Add((New-ChatLabel ("Not read: " + (($left | Select-Object -First 4 | ForEach-Object { [string]$_.path + " (" + [string]$_.reason + ")" }) -join "; ")) "muted" ($chatWidth - 24))) }
  Add-InSurface $s $stack
  $Flow.Controls.Add($s)
  $i = 0
  foreach ($sg in @($d.suggestions | Select-Object -First 5)) {
    $i++
    $b = New-ChatButton ([string]$i + "    " + [string]$sg.title + $(if ((Get-ChatProp $sg "paths")) { "`n      " + ((@($sg.paths) | Select-Object -First 3) -join ", ") } else { "" })) "option"
    $b.Tag = [string]$sg.prompt
    $b.add_Click({ Invoke-ChatRefine ([string]$this.Tag) })
    $Flow.Controls.Add($b)
    $c.options += $b
  }
  if ($d.fallback -and $d.reason) { $Flow.Controls.Add((New-ChatLabel ("The model gave no suggestions (" + [string]$d.reason + "); these are the usual ones.") "muted")) }
  $comp = New-ChatComposer "Or say what to do with them..." "" 1 "Continue (Enter)" $false
  $box = $comp.Tag.box
  $box.add_KeyDown({ param($s, $e) if ($e.KeyCode -eq "Enter" -and -not $e.Shift) { $e.SuppressKeyPress = $true; Invoke-ChatRefine $this.Text } })
  $comp.Tag.send.add_Click({ Invoke-ChatRefine $script:qc.box.Text })
  $Flow.Controls.Add($comp)
  $Flow.Controls.Add((New-ChatLabel "Press 1-$i or type. Nothing changes yet." "muted"))
  $c.box = $box
  if ($c.options.Count) { $c.focus = $c.options[0] }
}

function Show-ChatQuestion($Flow) {
  $c = $script:qc
  $qs = @($c.refine.questions)
  $n = $qs.Count
  $q = $qs[$c.qi]
  $qid = [string]$q.id
  Add-ChatHeader $Flow (Get-ChatName ([string]$c.draft) 30) ("Question " + ($c.qi + 1) + " of " + $n) "back" $null
  $bar = New-Object System.Windows.Forms.TableLayoutPanel
  $bar.ColumnCount = $n
  $bar.RowCount = 1
  $bar.Width = $chatWidth
  $bar.Height = 4
  $bar.Margin = New-Object System.Windows.Forms.Padding 0, 0, 0, 6
  $bar.BackColor = $chatBack
  for ($k = 0; $k -lt $n; $k++) {
    [void]$bar.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle ([System.Windows.Forms.SizeType]::Percent), (100 / $n)))
    $seg = New-Object System.Windows.Forms.Panel
    $seg.Dock = "Fill"
    $seg.Margin = New-Object System.Windows.Forms.Padding 0, 0, 3, 0
    $seg.BackColor = $(if ($k -le $c.qi) { $chatAccent } else { $chatLine })
    $bar.Controls.Add($seg, $k, 0)
  }
  $Flow.Controls.Add($bar)
  $head = New-ChatLabel ([string]$q.question) "head"
  $Flow.Controls.Add($head)
  if ($q.why) { $Flow.Controls.Add((New-ChatLabel ([string]$q.why) "muted")) }
  $list = @()
  if ($q.suggested) { $list += [string]$q.suggested }
  foreach ($o in @($q.options)) { if ($o -and $list -notcontains [string]$o) { $list += [string]$o } }
  $current = [string]$c.answers[$qid]
  $i = 0
  foreach ($o in $list) {
    $i++
    $b = New-ChatButton ([string]$i + "    " + $o + $(if ($o -eq [string]$q.suggested) { "    (suggested)" } else { "" })) "option"
    $b.Tag = $o
    $b.AccessibleName = $o + $(if ($o -eq [string]$q.suggested) { ", suggested" } else { "" })
    Set-ChatSelected $b ($current -eq $o)
    $b.add_Click({ Select-ChatOption $this })
    $Flow.Controls.Add($b)
    $c.options += $b
  }
  $i++
  $other = New-ChatButton ([string]$i + "    Something else") "option"
  $other.Tag = ""
  $other.AccessibleName = "Something else: type your own answer"
  $own = ($current -and $list -notcontains $current)
  Set-ChatSelected $other $own
  $other.add_Click({ Select-ChatOption $this })
  $Flow.Controls.Add($other)
  $c.options += $other
  $comp = New-ChatComposer "Type your answer" $(if ($own) { $current } else { "" }) 1 "" $false
  $box = $comp.Tag.box
  $c.qid = $qid
  $box.add_TextChanged({ if ($this.Text.Trim()) { $script:qc.answers[[string]$script:qc.qid] = $this.Text; foreach ($o in $script:qc.options) { Set-ChatSelected $o ([string]$o.Tag -eq "") } } })
  $box.add_KeyDown({ param($s, $e) if ($e.KeyCode -eq "Enter") { $e.SuppressKeyPress = $true; Step-ChatNext } })
  $comp.Visible = $own -or $list.Count -eq 0
  $Flow.Controls.Add($comp)
  $c.box = $box
  $c.otherBox = $comp
  $use = New-ChatButton "Use the suggestion" "tertiary"
  $use.Enabled = [bool]$q.suggested
  $use.add_Click({ $q = @($script:qc.refine.questions)[$script:qc.qi]; $script:qc.answers[[string]$q.id] = [string]$q.suggested; Step-ChatNext })
  $skip = New-ChatButton "Skip the rest" "tertiary"
  $script:deskTip.SetToolTip($skip, "Take the suggestion (or let Reckon decide) for this and every later question")
  $skip.add_Click({ Submit-ChatAnswers })
  $last = ($c.qi -ge $n - 1)
  $next = New-ChatButton $(if ($last) { "Write the card  Enter" } else { "Next  Enter" }) "primary"
  $next.add_Click({ Step-ChatNext })
  $Flow.Controls.Add((New-ChatActions @($use, $(if (-not $last) { $skip })) $next))
  $Flow.Controls.Add((New-ChatLabel "Keys 1-$i pick an answer; Esc goes back. An unanswered question takes the suggestion." "muted"))
  $sel = @($c.options | Where-Object { $script:ui -and $_.Selected })
  $c.focus = $(if ($own) { $box } elseif ($sel.Count) { $sel[0] } elseif ($c.options.Count) { $c.options[0] } else { $next })
}

function Select-ChatOption($Button) {
  $c = $script:qc
  foreach ($o in $c.options) { Set-ChatSelected $o ($o -eq $Button) }
  if ($c.step -eq "question") {
    $q = @($c.refine.questions)[$c.qi]
    if ([string]$Button.Tag) { $c.answers[[string]$q.id] = [string]$Button.Tag; $c.otherBox.Visible = $false; Set-ChatPlace }
    else { $c.otherBox.Visible = $true; $c.answers[[string]$q.id] = [string]$c.box.Text; Set-ChatPlace; [void]$c.box.Focus() }
  } elseif ($c.step -eq "answer") {
    $c.pick = [string]$Button.Tag
    if (-not $c.pick) { [void]$c.box.Focus() }
  }
}

function Step-ChatNext {
  $c = $script:qc
  if ($c.step -ne "question") { return }
  if ($c.qi -lt @($c.refine.questions).Count - 1) { $c.qi++; Show-ChatPanel } else { Submit-ChatAnswers }
}

function Add-ChatPathRow($Stack, [string]$Verb, $Colour, [string]$Path, [string]$Note) {
  $t = New-Object System.Windows.Forms.TableLayoutPanel
  $t.ColumnCount = 2
  $t.RowCount = 1
  [void]$t.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle ([System.Windows.Forms.SizeType]::Absolute), 92))
  [void]$t.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle ([System.Windows.Forms.SizeType]::Percent), 100))
  $t.Width = $chatWidth - 24
  $t.AutoSize = $true
  $t.AutoSizeMode = "GrowAndShrink"
  $t.BackColor = $chatSurface
  $t.Margin = New-Object System.Windows.Forms.Padding 0, 1, 0, 1
  $v = New-ChatLabel $Verb "title"
  $v.Font = $chatSmall
  $v.ForeColor = $Colour
  $t.Controls.Add($v, 0, 0)
  $p = New-ChatLabel ($Path + $(if ($Note) { "  - " + $Note } else { "" })) "mono" ($chatWidth - 24 - 96)
  $t.Controls.Add($p, 1, 0)
  $Stack.Controls.Add($t)
}

# A fold of the card: its header shows the count and opens or closes the part; the choice is kept for this card.
function Add-ChatFold($Stack, [string]$Id, [string]$Label, [bool]$Open, [scriptblock]$Body) {
  $c = $script:qc
  $isOpen = $(if ($c.folds.ContainsKey($Id)) { [bool]$c.folds[$Id] } else { $Open })
  $head = New-ChatButton (([string][char]$(if ($isOpen) { 0x25BE } else { 0x25B8 })) + "  " + $Label) "row" ($Stack.Width)
  if ($script:ui) { $head.Fill = $chatSurface; $head.HoverFill = New-Rgb 42 42 40; $head.ForeColor = $chatMuted; $head.Font = $chatSmall; $head.Padding = New-Object System.Windows.Forms.Padding 0, 0, 0, 0; $head.Fit($Stack.Width) }
  else { $head.BackColor = $chatSurface; $head.ForeColor = $chatMuted }
  $head.AccessibleName = $Label + $(if ($isOpen) { ", open" } else { ", closed" })
  $head.Tag = @{ id = $Id; open = $isOpen }
  $head.add_Click({ $script:qc.folds[[string]$this.Tag.id] = -not [bool]$this.Tag.open; Show-ChatPanel })
  $Stack.Controls.Add($head)
  if ($isOpen) { & $Body }
}

function Show-ChatCard($Flow) {
  $c = $script:qc
  $rf = $c.refine
  $sum = $rf.summary
  Add-ChatHeader $Flow "Ready to start" "" "card" $null
  # A long card scrolls in its own frame so that Edit and Start task stay in view; its parts fold.
  $area = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position).WorkingArea
  $maxCard = [int]($area.Height * 0.45)
  $s = New-ChatSurface "card"
  $w = $chatWidth - 24 - 18
  $stack = New-ChatStack $w $chatSurface
  $title = $(if ($sum -and $sum.title) { [string]$sum.title } else { ([string]$rf.text -split "`n")[0] })
  $stack.Controls.Add((New-ChatLabel $title "head" $w))
  $check = $(if ($rf.until) { [string]$rf.until } elseif ($sum -and @($sum.checks).Count) { [string]@($sum.checks)[0] } else { "" })
  $where = $(if ($rf.write) { "Works directly in " + (Split-Path -Leaf ([string]$c.workspace)) + "; only the files below are its to change." } else { "Changes no files." })
  $stack.Controls.Add((New-ChatLabel ($where + $(if ($check) { " Checks with: " + $check } else { "" })) "soft" $w))
  $changes = @(); if ($sum) { $changes = @($sum.changes) }
  $keeps = @(@($rf.forbidden) + $(if ($sum) { @($sum.keeps) } else { @() }) | Where-Object { $_ } | Select-Object -Unique)
  $script:cardFold = @{ stack = $stack; rf = $rf; changes = $changes; keeps = $keeps; w = $w; sum = $sum }
  Add-ChatFold $stack "changes" ("What will change (" + $(if ($rf.write) { $changes.Count + $keeps.Count } else { 1 }) + ")") $true {
    $f = $script:cardFold
    if (-not $f.rf.write) { Add-ChatPathRow $f.stack "Nothing" $chatGreen "read only" "the task reads and answers; it changes no files" }
    else {
      foreach ($ch in $f.changes) { if ($ch.create) { Add-ChatPathRow $f.stack "Adds" $chatGreen ([string]$ch.path) "" } else { Add-ChatPathRow $f.stack "May change" $chatAmber ([string]$ch.path) "" } }
      if (-not $f.changes.Count) { Add-ChatPathRow $f.stack "May change" $chatAmber "files in the project" "the card names none; see the full card" }
      foreach ($k in $f.keeps) { Add-ChatPathRow $f.stack "Leaves alone" $chatMuted ([string]$k) "" }
    }
  }
  if ($sum -and @($sum.steps).Count) {
    Add-ChatFold $stack "steps" ("Steps (" + @($sum.steps).Count + ")") (@($sum.steps).Count -le 3) {
      $f = $script:cardFold
      foreach ($st in @($f.sum.steps)) { $f.stack.Controls.Add((New-ChatLabel ([string][char]0x2022 + "  " + [string]$st) "soft" $f.w)) }
    }
  }
  $assume = @($rf.assumptions | Where-Object { $_ })
  if ($assume.Count) {
    $script:cardFold.assume = $assume
    Add-ChatFold $stack "assumes" ("Reckon assumes (" + $assume.Count + ")") $false {
      $f = $script:cardFold
      foreach ($a in $f.assume) { $f.stack.Controls.Add((New-ChatLabel ([string][char]0x2022 + "  " + [string]$a) "soft" $f.w)) }
    }
  }
  Add-ChatFold $stack "full" "The full card" $false {
    $f = $script:cardFold
    $full = New-Object System.Windows.Forms.TextBox
    $full.Multiline = $true; $full.ReadOnly = $true; $full.ScrollBars = "Vertical"; $full.BorderStyle = "None"
    $full.BackColor = $chatSurface; $full.ForeColor = $chatSoft; $full.Font = $chatMono
    $full.Width = $f.w; $full.Height = 220; $full.Text = ([string]$f.rf.text) -replace "`r?`n", "`r`n"
    $full.AccessibleName = "The full card"
    $f.stack.Controls.Add($full)
  }
  Add-InSurface $s $stack
  $scroll = New-Object System.Windows.Forms.Panel
  $scroll.AutoScroll = $true
  $scroll.BackColor = $chatBack
  $scroll.Margin = New-Object System.Windows.Forms.Padding 0, 2, 0, 2
  $scroll.Width = $chatWidth
  $scroll.Height = [Math]::Min($s.Height + 2, $maxCard)
  $scroll.TabStop = $true
  $scroll.AccessibleName = "The task card"
  $s.Location = New-Object System.Drawing.Point 0, 0
  $s.Width = $chatWidth - 18
  $scroll.Controls.Add($s)
  $scroll.add_MouseEnter({ [void]$this.Focus() })
  $Flow.Controls.Add($scroll)
  $Flow.Controls.Add((New-ChatLabel "Nothing runs until you press Start task." "soft"))
  $edit = New-ChatButton "Edit"
  $edit.add_Click({ Open-ChatOwn ([string]$script:qc.refine.text) })
  $go = New-ChatButton "Start task  Ctrl+Enter" "primary"
  $go.add_Click({ Start-ChatTask $false })
  $Flow.Controls.Add((New-ChatActions @($edit) $go))
  $c.focus = $go
}

function Open-ChatOwn([string]$Text) {
  $c = $script:qc
  if (-not $Text.Trim() -and $c.draft) { $Text = [string]$c.draft }
  $c.ownText = $Text
  $c.ownWrite = $(if ([string]$c.refine.status -eq "ready") { [bool]$c.refine.write } else { $true })
  $c.ownUntil = $(if ($c.refine -and $c.refine.until) { [string]$c.refine.until } else { "" })
  $c.step = "own"
  Show-ChatPanel
}

function Show-ChatOwn($Flow) {
  $c = $script:qc
  Add-ChatHeader $Flow "Your task card" "" "own" $null
  $Flow.Controls.Add((New-ChatLabel "Write what Reckon should do and when it is done. This card is what runs." "soft"))
  $comp = New-ChatComposer "What to do, which files, how to tell it is done..." (([string]$c.ownText) -replace "`r?`n", "`r`n") 8 "" $false
  $box = $comp.Tag.box
  $box.ScrollBars = "Vertical"
  $box.add_TextChanged({ $script:qc.ownText = $this.Text })
  $box.add_KeyDown({ param($s, $e) if ($e.KeyCode -eq "Enter" -and $e.Control) { $e.SuppressKeyPress = $true; Start-ChatTask $true } })
  $Flow.Controls.Add($comp)
  $wr = New-Object System.Windows.Forms.CheckBox
  $wr.Text = "It may change files in " + (Split-Path -Leaf ([string]$c.workspace))
  $wr.Checked = [bool]$c.ownWrite
  $wr.AutoSize = $true
  $wr.Font = $chatFont
  $wr.ForeColor = $chatFore
  $wr.BackColor = $chatBack
  $wr.add_CheckedChanged({ $script:qc.ownWrite = $this.Checked })
  $Flow.Controls.Add($wr)
  $Flow.Controls.Add((New-ChatLabel "Check command (optional), e.g. npm test" "muted"))
  $until = New-ChatComposer "npm test" ([string]$c.ownUntil) 1 "" $false
  $until.Tag.box.Font = $chatMono
  $until.Tag.box.add_TextChanged({ $script:qc.ownUntil = $this.Text })
  $Flow.Controls.Add($until)
  $Flow.Controls.Add((New-ChatLabel "Nothing runs until you press Start task." "soft"))
  $go = New-ChatButton "Start task  Ctrl+Enter" "primary"
  $go.add_Click({ Start-ChatTask $true })
  $back = New-ChatButton "Back"
  $back.add_Click({ Step-ChatBack })
  $Flow.Controls.Add((New-ChatActions @($back) $go))
  $c.box = $box
}

function Show-ChatError($Flow) {
  $c = $script:qc
  $reason = [string]$c.refine.reason
  $noKey = $reason -match "(?i)api[ _-]?key|RECKON_API_KEY|no-api-key|unauthori[sz]ed|401"
  Add-ChatHeader $Flow (Get-ChatName $(if ($c.draft) { [string]$c.draft } else { "Reckon" }) 34) "" "error" $null
  $s = New-ChatSurface "alert"
  $w = $chatWidth - 24
  $stack = New-ChatStack $w (New-Rgb 52 34 30)
  $stack.Controls.Add((New-ChatLabel $(if ($noKey) { "Reckon is not connected to its model" } else { "Reckon could not prepare the task" }) "title" $w))
  $why = New-ChatLabel $(if ($noKey) { "It needs a DeepSeek API key to ask questions and write the card. Your task and files are kept." } else { $reason }) "soft" $w
  $why.ForeColor = New-Rgb 228 194 186
  $stack.Controls.Add($why)
  Add-InSurface $s $stack
  $Flow.Controls.Add($s)
  $row = New-ChatRow
  if ($noKey) {
    $key = New-ChatButton "Set up the key" "primary"
    $key.add_Click({ Open-Dashboard "#/setup"; Close-Chat })
    $row.Controls.Add($key)
    $c.focus = $key
  }
  if ($c.draft) {
    $again = New-ChatButton "Try again" $(if ($noKey) { "secondary" } else { "primary" })
    $again.add_Click({ Invoke-ChatRefine ([string]$script:qc.draft) })
    $row.Controls.Add($again)
    if (-not $c.focus) { $c.focus = $again }
    $own = New-ChatButton "Write the card myself" "tertiary"
    $own.add_Click({ Open-ChatOwn ([string]$script:qc.draft) })
    $row.Controls.Add($own)
  }
  $Flow.Controls.Add($row)
  $Flow.Controls.Add((New-ChatLabel "A task never starts without a card you have read." "muted"))
}

function Show-ChatAnswer($Flow) {
  $c = $script:qc
  $q = $c.target
  $name = $(if ($q.brief) { [string]$q.brief } else { [string]$q.title })
  $waiting = @($c.questions).Count
  Add-ChatHeader $Flow $name $(if ($waiting -gt 1) { "1 of " + $waiting + " waiting" } else { "Needs your answer" }) "home" $null
  $ctx = New-ChatRow
  $ctx.Controls.Add((New-ChatLabel "The run waits for this answer; it continues when you send it." "muted"))
  $open = New-ChatButton "Open the run" "link"
  $open.Tag = [string]$q.jobId
  $open.add_Click({ Open-Dashboard ("#/jobs/" + [string]$this.Tag); Close-Chat $true })
  $ctx.Controls.Add($open)
  $Flow.Controls.Add($ctx)
  $Flow.Controls.Add((New-ChatLabel ([string]$q.question) "head"))
  $list = @()
  if ($q.suggested) { $list += [string]$q.suggested }
  foreach ($o in @($q.options)) { if ($o -and $list -notcontains [string]$o) { $list += [string]$o } }
  $i = 0
  foreach ($o in $list) {
    $i++
    $b = New-ChatButton ([string]$i + "    " + $o + $(if ($o -eq [string]$q.suggested) { "    (suggested)" } else { "" })) "option"
    $b.Tag = $o
    Set-ChatSelected $b ([string]$c.pick -eq $o)
    $b.add_Click({ Select-ChatOption $this })
    $Flow.Controls.Add($b)
    $c.options += $b
  }
  $comp = New-ChatComposer "Or type your answer..." "" 2 "Send the answer (Enter)" $false
  $box = $comp.Tag.box
  $box.add_TextChanged({ if ($this.Text.Trim()) { foreach ($o in $script:qc.options) { Set-ChatSelected $o $false }; $script:qc.pick = "" } })
  $box.add_KeyDown({ param($s, $e) if ($e.KeyCode -eq "Enter" -and -not $e.Shift) { $e.SuppressKeyPress = $true; Send-ChatAnswer } })
  $comp.Tag.send.add_Click({ Send-ChatAnswer })
  $Flow.Controls.Add($comp)
  $Flow.Controls.Add((New-ChatLabel "Picking an option does not send it: press Enter or the arrow." "muted"))
  $c.box = $box
  $sel = @($c.options | Where-Object { [string]$_.Tag -eq [string]$c.pick })
  $c.focus = $(if ($sel.Count) { $sel[0] } else { $box })
}

function Send-ChatAnswer {
  $c = $script:qc
  $text = $(if ($c.box -and $c.box.Text.Trim()) { $c.box.Text } else { [string]$c.pick })
  if (-not $text.Trim()) { $c.notice = "Pick an answer or type one."; Show-ChatPanel; return }
  Send-ChatSteer ([string]$c.target.jobId) $text "The answer is on its way to the run"
}

function Show-ChatSteer($Flow) {
  $c = $script:qc
  $j = $c.target
  Add-ChatHeader $Flow $(if ($j.title) { [string]$j.title } else { [string]$j.id }) "Running" "home" $null
  $Flow.Controls.Add((New-ChatLabel "Send a note to the running task. It reads it at its next step." "soft"))
  $comp = New-ChatComposer "A note for the run..." "" 2 "Send the note (Enter)" $false
  $box = $comp.Tag.box
  $box.add_KeyDown({ param($s, $e) if ($e.KeyCode -eq "Enter" -and -not $e.Shift) { $e.SuppressKeyPress = $true; Send-ChatSteer ([string]$script:qc.target.id) $this.Text "The note is on its way to the run" } })
  $comp.Tag.send.add_Click({ Send-ChatSteer ([string]$script:qc.target.id) $script:qc.box.Text "The note is on its way to the run" })
  $Flow.Controls.Add($comp)
  $stop = New-ChatButton "Stop the run"
  $stop.Tag = [string]$j.id
  $stop.add_Click({
    $answer = [System.Windows.Forms.MessageBox]::Show("Stop the run? Files it already changed stay changed.", "Reckon", "YesNo", "Question")
    if ([string]$answer -ne "Yes") { return }
    [void](Invoke-Serve "POST" ("/api/jobs/" + [string]$this.Tag + "/cancel"))
    Close-Chat $true
    Show-PetBubble "The run is stopped"
  })
  $open = New-ChatButton "Open in the dashboard" "tertiary"
  $open.Tag = [string]$j.id
  $open.add_Click({ Open-Dashboard ("#/jobs/" + [string]$this.Tag); Close-Chat $true })
  $Flow.Controls.Add((New-ChatActions @($stop, $open) $null))
  $c.box = $box
}

function Show-QuickChat($Drop = $null, [bool]$Fresh = $false) {
  if ($script:chat -and -not $Fresh) {
    if (-not $script:chat.Visible) { $script:chatPrev = $(if ($script:ui) { [ReckonUi.Native]::GetForegroundWindow() } else { [IntPtr]::Zero }); $script:chat.Show(); Show-ChatPanel }
    $script:chat.Activate()
    return
  }
  if ($script:chat) { Stop-ChatJob; Close-Chat $true }
  $attention = Invoke-Serve "GET" "/api/attention"
  $listed = Invoke-Serve "GET" "/api/jobs?limit=50"
  $status = Invoke-Serve "GET" "/api/status"
  if (-not $status) { Show-Balloon "Reckon" "The service is not running." ""; return }
  $questions = @()
  if ($attention) { $questions = @(@($attention.questions) | Where-Object { Get-ChatProp $_ "allowed" } | ForEach-Object { ConvertTo-ChatQuestion $_ }) }
  $running = @()
  if ($listed) { $running = @(@($listed.jobs) | Where-Object { ((Get-ChatProp $_ "status") -eq "running" -or (Get-ChatProp $_ "status") -eq "queued") -and (Get-ChatProp $_ "allowed") } | ForEach-Object { ConvertTo-ChatJob $_ }) }
  $workspaces = @($status.workspaces)
  $script:chatPrev = $(if ($script:ui) { [ReckonUi.Native]::GetForegroundWindow() } else { [IntPtr]::Zero })
  $f = $(if ($script:ui) { New-Object ReckonUi.PanelForm } else { New-Object System.Windows.Forms.Form })
  $f.FormBorderStyle = "None"
  $f.TopMost = $true
  $f.ShowInTaskbar = $false
  $f.StartPosition = "Manual"
  $f.BackColor = $chatBack
  $f.AutoSize = $true
  $f.AutoSizeMode = "GrowAndShrink"
  $f.KeyPreview = $true
  $f.Text = "Reckon Quick Chat"
  $f.AccessibleName = "Reckon Quick Chat"
  $f.add_KeyDown({ param($s, $e)
    $c = $script:qc
    if ($e.KeyCode -eq "Escape") { $e.SuppressKeyPress = $true; Step-ChatBack; return }
    if ($e.Control -and $e.KeyCode -eq "Enter" -and $c.step -eq "card") { $e.SuppressKeyPress = $true; Start-ChatTask $false; return }
    if ($e.Control -and $e.KeyCode -eq "Enter" -and $c.step -eq "own") { $e.SuppressKeyPress = $true; Start-ChatTask $true; return }
    $typing = $c.box -and $c.box.Focused
    if ($typing) { return }
    $n = -1
    if ($e.KeyCode -ge [System.Windows.Forms.Keys]::D1 -and $e.KeyCode -le [System.Windows.Forms.Keys]::D9) { $n = [int]$e.KeyCode - [int][System.Windows.Forms.Keys]::D1 }
    if ($e.KeyCode -ge [System.Windows.Forms.Keys]::NumPad1 -and $e.KeyCode -le [System.Windows.Forms.Keys]::NumPad9) { $n = [int]$e.KeyCode - [int][System.Windows.Forms.Keys]::NumPad1 }
    if ($n -ge 0 -and $n -lt $c.options.Count) {
      $e.SuppressKeyPress = $true
      if ($c.step -eq "actions") { $c.options[$n].PerformClick() } else { Select-ChatOption $c.options[$n]; [void]$c.options[$n].Focus() }
      return
    }
    if ($e.KeyCode -eq "Enter" -and $c.step -eq "question") { $e.SuppressKeyPress = $true; Step-ChatNext; return }
    if ($e.KeyCode -eq "Enter" -and $c.step -eq "answer") { $e.SuppressKeyPress = $true; Send-ChatAnswer; return }
  })
  $flow = New-ChatStack ($chatWidth + 32) $chatBack
  $flow.MaximumSize = New-Object System.Drawing.Size ($chatWidth + 32), 0
  $flow.Padding = New-Object System.Windows.Forms.Padding 12, 8, 12, 12
  $f.Controls.Add($flow)
  $f.add_SizeChanged({ Set-ChatPlace; $this.Invalidate() })
  $f.add_FormClosed({ Stop-ChatJob; $script:chat = $null; $script:qc = $null })
  $script:qc = @{ form = $f; flow = $flow; questions = $questions; running = $running; workspaces = $workspaces; workspace = $(if ($workspaces.Count) { [string]$workspaces[0] } else { "" }); drop = $Drop; localSkipped = @(); step = $(if ($Drop) { "actions" } else { "home" }); refine = (ConvertTo-ChatRefine @{}); answers = @{}; qi = 0; draft = ""; busy = $null; job = $null; target = $null; box = $null; focus = $null; options = @(); pick = ""; notice = ""; full = $false; ownText = ""; ownWrite = $true; ownUntil = ""; otherBox = $null; elapsed = $null; startedTitle = ""; qlist = @(); qid = ""; folds = @{} }
  $script:chat = $f
  $f.Show()
  $f.Activate()
  Show-ChatPanel
}

# A status note near the pet: short-lived, never takes the focus (the Codex pet's status label).
$script:bubble = $null
function New-NoteForm {
  $b = $(if ($script:ui) { New-Object ReckonUi.PanelForm } else { New-Object System.Windows.Forms.Form })
  if ($script:ui) { $b.NoActivate = $true }
  $b.FormBorderStyle = "None"
  $b.TopMost = -not $script:ui
  $b.ShowInTaskbar = $false
  $b.StartPosition = "Manual"
  $b.BackColor = $chatBack
  $b.AutoSize = $true
  $b.AutoSizeMode = "GrowAndShrink"
  return $b
}

function Set-NotePlace($Form) {
  if ($script:desk) {
    $area = [System.Windows.Forms.Screen]::FromControl($script:desk).WorkingArea
    $x = $script:desk.Left + [int](($script:desk.Width - $Form.Width) / 2)
    $y = $script:desk.Top - $Form.Height - 6
    if ($y -lt $area.Top) { $y = $script:desk.Bottom + 6 }
  } else {
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $x = $area.Right - $Form.Width - 16
    $y = $area.Bottom - $Form.Height - 16
  }
  $Form.Left = [Math]::Max($area.Left, [Math]::Min($area.Right - $Form.Width, $x))
  $Form.Top = [Math]::Max($area.Top, [Math]::Min($area.Bottom - $Form.Height, $y))
}

function Show-PetBubble([string]$Text) {
  if (-not $Text) { return }
  # Without the helper a note could only be shown by activating it, which takes the focus: the tray balloon instead.
  if (-not $script:desk -or -not $script:ui) { Show-Balloon "Reckon" $Text ""; return }
  if ($script:bubble) { $script:bubble.Close(); $script:bubble = $null }
  $b = New-NoteForm
  $l = New-ChatLabel $(if ($Text.Length -gt 70) { $Text.Substring(0, 67) + "..." } else { $Text }) "text" 260
  $l.Margin = New-Object System.Windows.Forms.Padding 12, 7, 12, 7
  $l.add_Click({ Show-QuickChat })
  $b.Controls.Add($l)
  $b.Show()
  Set-NotePlace $b
  $script:bubble = $b
  $t = New-Object System.Windows.Forms.Timer
  $t.Interval = 5000
  $t.add_Tick({ $this.Stop(); $this.Dispose(); if ($script:bubble) { $script:bubble.Close(); $script:bubble = $null } })
  $t.Start()
}

# After Start task: what started, with Stop and View; it stays 8 s, longer while the pointer is on it.
function Show-StartedNote([string]$Title, [string]$TaskId) {
  if (-not $script:ui) { Show-Balloon "Reckon" ("Started: " + $Title) "#/jobs"; return }
  if ($script:bubble) { $script:bubble.Close(); $script:bubble = $null }
  $b = New-NoteForm
  $flow = New-Object System.Windows.Forms.FlowLayoutPanel
  $flow.AutoSize = $true
  $flow.AutoSizeMode = "GrowAndShrink"
  $flow.WrapContents = $false
  $flow.BackColor = $chatBack
  $flow.Padding = New-Object System.Windows.Forms.Padding 12, 8, 8, 8
  if ($script:ui) { $sp = New-Object ReckonUi.Spinner; $sp.BackColor = $chatBack; $sp.Margin = New-Object System.Windows.Forms.Padding 0, 10, 10, 0; $flow.Controls.Add($sp) }
  $texts = New-Object System.Windows.Forms.FlowLayoutPanel
  $texts.FlowDirection = "TopDown"
  $texts.AutoSize = $true
  $texts.WrapContents = $false
  $texts.BackColor = $chatBack
  $texts.Controls.Add((New-ChatLabel ("Started: " + (Get-ChatName $Title 34)) "title" 220))
  $texts.Controls.Add((New-ChatLabel "Hover the pet to see how it goes" "muted" 220))
  $flow.Controls.Add($texts)
  $stop = New-ChatButton "Stop" "tertiary"
  $stop.Tag = $TaskId
  $stop.add_Click({
    $id = [string]$this.Tag
    $listed = Invoke-Serve "GET" "/api/jobs?limit=20"
    $job = @(@($listed.jobs) | Where-Object { [string](Get-ChatProp $_ "taskId") -eq $id -or [string]$_.id -eq $id } | Select-Object -First 1)
    $jid = $(if ($job.Count) { [string]$job[0].id } else { $id })
    [void](Invoke-Serve "POST" ("/api/jobs/" + $jid + "/cancel"))
    if ($script:bubble) { $script:bubble.Close(); $script:bubble = $null }
    Show-PetBubble "The task is stopped"
  })
  $view = New-ChatButton "View"
  $view.add_Click({ Open-Dashboard "#/jobs"; if ($script:bubble) { $script:bubble.Close(); $script:bubble = $null } })
  $flow.Controls.Add($stop)
  $flow.Controls.Add($view)
  $b.Controls.Add($flow)
  $b.Show()
  Set-NotePlace $b
  $script:bubble = $b
  $t = New-Object System.Windows.Forms.Timer
  $t.Interval = 8000
  $t.add_Tick({
    if ($script:bubble -and $script:bubble.Bounds.Contains([System.Windows.Forms.Cursor]::Position)) { $this.Interval = 2000; return }
    $this.Stop(); $this.Dispose()
    if ($script:bubble) { $script:bubble.Close(); $script:bubble = $null }
  })
  $t.Start()
}

# Ctrl+Alt+Space opens Quick Chat from anywhere (when no other program holds the keys).
$script:hotkey = $null
if ($script:ui) {
  try {
    $script:hotkey = New-Object ReckonUi.Hotkey 3, 0x20
    $script:hotkey.add_Pressed({ if ($script:chat -and $script:chat.Visible -and $script:chat.ContainsFocus) { Close-Chat } else { Show-QuickChat } })
  } catch { $script:hotkey = $null }
}

# Called from Update-Tray: $Up is whether the service answered.
function Update-DeskPet([bool]$Up) {
  if (-not $Up) {
    if ($script:desk -and $script:deskDown.Count -and $script:deskKey -ne "down") {
      Set-DeskFrames $script:deskDown $true "Reckon: the service is not running"
      $script:deskKey = "down"
    }
    return
  }
  $st = Invoke-Serve "GET" "/api/pet/state"
  if (-not $st) { return }
  $script:deskState = $st
  $desktopItem.Checked = [bool]$st.desktop
  if (-not $st.desktop -or -not $st.shown) { Close-Desk; return }
  $size = [int]$st.size
  Show-Desk $size
  $script:deskJob = $(if ($st.jobId) { [string]$st.jobId } else { "" })
  $mood = [string]$st.mood
  if ($mood -ne $script:deskMood) {
    # A transition into done, waiting or failed sounds once, when sounds are on; any change wakes the pet.
    if ($script:deskPrimed -and $st.sounds -and @("done", "waiting", "failed") -contains $mood) { Play-PetSound $mood }
    if ($script:deskPrimed) { Show-PetBubble ([string]$st.label) }
    $script:deskMood = $mood
    $script:deskSince = Get-Date
    $script:deskSleeping = $false
  }
  $script:deskPrimed = $true
  if (-not $script:deskSleeping -and @("idle", "done", "cancelled") -contains $mood -and ((Get-Date) - $script:deskSince).TotalMinutes -ge $deskSleepMinutes) { $script:deskSleeping = $true }
  $worried = $(if ($st.worried) { "1" } else { "0" })
  $unread = [int]$st.unread
  $downKey = "{0}|{1}" -f $st.kind, $size
  if ($downKey -ne $script:deskDownKey) {
    $down = Get-StripFrames "mood=idle&pose=crashed" $size
    if ($down) { $script:deskDown = $down; $script:deskDownKey = $downKey }
  }
  $pose = $(if ($script:deskSleeping) { "sleeping" } else { "mood" })
  $key = "{0}|{1}|{2}|{3}|{4}|{5}" -f $st.kind, $size, $mood, $worried, $unread, $pose
  $label = "Reckon: " + [string]$st.label + $(if ($unread) { " - " + $unread + " result(s) not yet looked at" } else { "" })
  if ($key -ne $script:deskKey) {
    $frames = Get-StripFrames ("mood={0}&pose={1}&worried={2}&unread={3}" -f $mood, $pose, $worried, $unread) $size
    if (-not $frames) { return }
    $moving = $script:deskSleeping -or (@("idle", "refining", "thinking", "working", "waiting") -contains $mood)
    Set-DeskFrames $frames $moving $label
    $script:deskKey = $key
  } elseif ($script:deskBox) {
    $script:deskTip.SetToolTip($script:deskBox, $label)
  }
}

$deskTimer = New-Object System.Windows.Forms.Timer
$deskTimer.Interval = 125
$deskTimer.add_Tick({
  if (-not $script:deskBox -or -not $script:deskMoving -or $script:deskFrames.Count -lt 2) { return }
  $script:deskFrame = ($script:deskFrame + 1) % $script:deskFrames.Count
  $script:deskBox.Image = $script:deskFrames[$script:deskFrame]
})
$deskTimer.Start()

# -- the menu -------------------------------------------------------------------------------------------------
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$openItem = $menu.Items.Add("Open dashboard")
$openItem.add_Click({ Open-Dashboard })
# serve-onboarding (D7): the self-check opens the dashboard's Health page.
$checkItem = $menu.Items.Add("Self-check")
$checkItem.add_Click({ Open-Dashboard "#/health" })
# The Agents page with the token form and the prompt that connects another agent (Claude Code, Codex, Qwen Code, ...).
$connectItem = $menu.Items.Add("Connect an agent...")
$connectItem.add_Click({ Open-Dashboard "#/agents/connect" })
$jobsItem = New-Object System.Windows.Forms.ToolStripMenuItem "Running jobs"
[void]$menu.Items.Add($jobsItem)
$pauseItem = $menu.Items.Add("Pause new tasks")
$serviceItem = $menu.Items.Add("Start service")
$autostartItem = New-Object System.Windows.Forms.ToolStripMenuItem "Start with Windows"
[void]$menu.Items.Add($autostartItem)
$desktopItem = New-Object System.Windows.Forms.ToolStripMenuItem "Pet on the desktop"
[void]$menu.Items.Add($desktopItem)
$desktopItem.add_Click({
  [void](Invoke-ServeJson "/api/pet" @{ desktop = (-not $desktopItem.Checked) })
  Update-DeskPet $true
})
[void]$menu.Items.Add("-")
$quitItem = $menu.Items.Add("Quit tray")
$tray.ContextMenuStrip = $menu

$pauseItem.add_Click({
  $status = Invoke-Serve "GET" "/api/status"
  if ($status) { [void](Invoke-Serve "POST" $(if ($status.paused) { "/api/resume" } else { "/api/pause" })) }
  Update-Tray
})
$serviceItem.add_Click({
  if (Invoke-Serve "GET" "/api/status") {
    [void](Invoke-Serve "POST" "/api/shutdown")
  } else {
    # Restart with the workspaces the service last allowed (or RECKON_SERVE_WORKSPACES when it never ran here).
    $serveArgs = @("`"$Companion`"", "serve") + (Get-WorkspaceArgs | ForEach-Object { "`"$_`"" })
    Start-Process -FilePath $Node -ArgumentList $serveArgs -WindowStyle Hidden | Out-Null
  }
  Start-Sleep -Milliseconds 800
  Update-Tray
})
$autostartItem.add_Click({
  if ($autostartItem.Checked) {
    [void](Invoke-Companion @("serve", "autostart", "disable", "--json"))
  } else {
    $wsArgs = @(Get-WorkspaceArgs)
    if ($wsArgs.Count -eq 0 -and -not $env:RECKON_SERVE_WORKSPACES) {
      Show-Balloon "Reckon" "Start the service with --workspace first; autostart starts it with the same workspaces." ""
      return
    }
    [void](Invoke-Companion (@("serve", "autostart", "enable", "--json") + $wsArgs))
  }
  Update-Autostart
})
$quitItem.add_Click({ $timer.Stop(); $deskTimer.Stop(); $chatJobTimer.Stop(); if ($script:hotkey) { $script:hotkey.Release() }; Close-Desk; $tray.Visible = $false; $tray.Dispose(); [System.Windows.Forms.Application]::Exit() })

$menu.add_Opening({
  $jobsItem.DropDownItems.Clear()
  $listed = Invoke-Serve "GET" "/api/jobs?limit=50"
  $running = @()
  if ($listed) { $running = @($listed.jobs | Where-Object { $_.status -eq "running" -or $_.status -eq "queued" }) }
  if ($running.Count -eq 0) {
    $none = $jobsItem.DropDownItems.Add("(none)")
    $none.Enabled = $false
  }
  foreach ($job in $running) {
    $label = $(if ($job.title) { $job.title } else { $job.id })
    $entry = New-Object System.Windows.Forms.ToolStripMenuItem $label
    # The job id rides on the item's Tag: a GetNewClosure() handler cannot see this script's functions.
    $open = $entry.DropDownItems.Add("Open")
    $open.Tag = [string]$job.id
    $open.add_Click({ Open-Dashboard ("#/jobs/" + [string]$this.Tag) })
    if ($job.allowed) {
      $cancel = $entry.DropDownItems.Add("Cancel")
      $cancel.Tag = [string]$job.id
      $cancel.add_Click({ [void](Invoke-Serve "POST" ("/api/jobs/" + [string]$this.Tag + "/cancel")); Update-Tray })
    }
    [void]$jobsItem.DropDownItems.Add($entry)
  }
})

function Update-Autostart {
  $result = Invoke-Companion @("serve", "autostart", "status", "--json")
  try { $autostartItem.Checked = [bool](($result | ConvertFrom-Json).enabled) } catch { $autostartItem.Checked = $false }
}

# -- state and notifications ----------------------------------------------------------------------------------
$script:seenEnded = @{}
$script:seenQuestions = @{}
$script:primed = $false

function Update-Tray {
  $status = Invoke-Serve "GET" "/api/status"
  if (-not $status) {
    $tray.Icon = $icons["down"]; $tray.Text = "Reckon: service not running"
    $serviceItem.Text = "Start service"; $pauseItem.Enabled = $false
    Update-DeskPet $false
    return
  }
  $serviceItem.Text = "Stop service"; $pauseItem.Enabled = $true
  Update-PetIcons
  try { Update-DeskPet $true } catch { }
  $script:workspaces = @($status.workspaces)
  $pauseItem.Text = $(if ($status.paused) { "Resume new tasks" } else { "Pause new tasks" })
  $attention = Invoke-Serve "GET" "/api/attention"
  if (-not $attention) { return }
  $now = [DateTime]::UtcNow
  $recentFailed = @($attention.recent | Where-Object { $_.status -eq "failed" -and ($now - [DateTime]::Parse($_.completedAt).ToUniversalTime()).TotalMinutes -le 10 })
  $recentDone = @($attention.recent | Where-Object { $_.status -eq "completed" -and ($now - [DateTime]::Parse($_.completedAt).ToUniversalTime()).TotalMinutes -le 10 })
  $state = "idle"; $text = "Reckon: idle"
  if ($status.paused) { $state = "paused"; $text = "Reckon: paused" }
  if ($recentDone.Count -gt 0) { $state = "done"; $text = "Reckon: a run finished" }
  if ($recentFailed.Count -gt 0) { $state = "failed"; $text = "Reckon: a run failed" }
  if ($status.queue.running -gt 0) { $state = "working"; $text = ("Reckon: {0} running" -f $status.queue.running) }
  if (@($attention.questions).Count -gt 0) { $state = "waiting"; $text = "Reckon: a run is waiting for you" }
  $tray.Icon = $icons[$state]
  $tray.Text = $(if ($text.Length -gt 63) { $text.Substring(0, 63) } else { $text })

  # One balloon per run that ended and per question, never for what was already there when the tray started.
  foreach ($q in @($attention.questions)) {
    $key = [string]$q.jobId + "|" + [string]$q.questionId + "|" + [string]$q.at
    if ($script:seenQuestions.ContainsKey($key)) { continue }
    $script:seenQuestions[$key] = $true
    # ENG-43: the title names the task (its brief), not the generic job title.
    $what = $(if ($q.brief) { [string]$q.brief } else { [string]$q.title })
    if ($script:primed) { Show-Balloon ("Reckon asks: " + $what) $q.question ("#/jobs/" + $q.jobId) }
  }
  foreach ($r in @($attention.recent)) {
    $key = [string]$r.jobId
    if ($script:seenEnded.ContainsKey($key)) { continue }
    $script:seenEnded[$key] = $true
    if ($script:primed) {
      $word = @{ completed = "finished"; failed = "ended NOT DONE"; cancelled = "was cancelled" }[[string]$r.status]
      # ENG-43: the task's brief as the title and the result's headline as the text.
      $what = $(if ($r.brief) { [string]$r.brief } else { [string]$r.title })
      $said = $(if ($r.outcome) { Get-PlainLine ([string]$r.outcome) 200 } else { "The run " + $word + "." })
      Show-Balloon ("Reckon: " + $what) $said ("#/jobs/" + $r.jobId)
    }
  }
  $script:primed = $true
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = [Math]::Max(2, $PollSeconds) * 1000
$timer.add_Tick({ try { Update-Tray } catch { } })
Update-Tray
Update-Autostart
$timer.Start()
[System.Windows.Forms.Application]::Run()
