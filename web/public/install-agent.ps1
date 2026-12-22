# Installs and starts the Job Board apply agent (Windows).
#
#   irm https://job-two-xi.vercel.app/install-agent.ps1 | iex
#
# The board's Auto-apply page hands out that line; it carries no keys. The
# script pairs with the board first: it opens /auto-apply?pair=<code> in your
# browser, where you press Connect, and collects the agent's two keys itself
# once you have (POST /api/agent/pair, /api/agent/pair/claim). Meanwhile it
# downloads the agent into Downloads\job-board-agent
# and the extension beside it (the agent's own browser loads that copy),
# runs the agent's npm install and npm run setup (its packages come from
# npm, its browser from Playwright's download server, as with the manual
# steps), writes %USERPROFILE%\.jobboard-agent\config.json (other settings
# there are kept), and starts the agent now and whenever you sign in.
# Running it again updates everything in place. Needs Node.js 20 or newer.
# JOB_BOARD_SITE picks another job board, JOB_BOARD_DIR another folder,
# JOB_BOARD_ACCOUNTS (true/false) whether it signs in to job sites,
# JOB_BOARD_TAILOR (off/ask/honest/aggressive) resume tailoring,
# JOB_BOARD_HEADLESS (true/false) whether it runs without a window,
# JOBBOARD_AGENT_HOME the settings folder, JOB_BOARD_NO_START=1 installs
# without starting it. JOB_BOARD_AGENT_KEY and JOB_BOARD_EXTENSION_KEY, when
# both are set, are used instead of pairing. The keys go only into config.json.

# Its own scope: irm | iex runs a script in your session, and nothing here
# (variables, error preference) should stay behind in it.
& {
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$site = if ($env:JOB_BOARD_SITE) { $env:JOB_BOARD_SITE } else { 'https://job-two-xi.vercel.app' }
$dir = if ($env:JOB_BOARD_DIR) { $env:JOB_BOARD_DIR } else { Join-Path (Join-Path $HOME 'Downloads') 'job-board-agent' }
$extDir = Join-Path (Split-Path $dir -Parent) 'job-board-extension'
$agentHome = if ($env:JOBBOARD_AGENT_HOME) { $env:JOBBOARD_AGENT_HOME } else { Join-Path $HOME '.jobboard-agent' }
$keyPattern = '^jbt_[A-Za-z0-9_-]{43}$'

if ($site -notmatch '^(https://|http://localhost:|http://127\.0\.0\.1:)') {
  Write-Host 'JOB_BOARD_SITE must start with https:// (or be localhost).'; return
}
$major = 0
if (Get-Command node -ErrorAction SilentlyContinue) { try { $major = [int]((& node -v) -replace '^v(\d+).*$', '$1') } catch {} }
if ($major -lt 20) {
  Write-Host 'The agent needs Node.js 20 or newer. Install it from https://nodejs.org, then run this again.'; return
}

function Test-Agent($path) {
  $p = Join-Path $path 'package.json'
  if (-not (Test-Path $p)) { return $false }
  try { return (Get-Content $p -Raw -Encoding UTF8 | ConvertFrom-Json).name -eq 'jobboard-agent' } catch { return $false }
}
function Test-Extension($path) {
  $m = Join-Path $path 'manifest.json'
  if (-not (Test-Path $m)) { return $false }
  try { return (Get-Content $m -Raw -Encoding UTF8 | ConvertFrom-Json).name -eq 'Job Board Capture' } catch { return $false }
}
# Never write over a folder that holds something else, or a git checkout.
foreach ($t in @(@($dir, 'agent', ${function:Test-Agent}), @($extDir, 'extension', ${function:Test-Extension}))) {
  $path, $what, $test = $t
  if ((Test-Path $path) -and (Get-ChildItem $path -Force | Select-Object -First 1) -and -not (& $test $path)) {
    Write-Host "$path already exists and isn't the $what. Nothing was changed."; return
  }
  if (Test-Path (Join-Path $path '.git')) { Write-Host "$path is a git checkout. Nothing was changed."; return }
}

# A running agent holds its files: stop it (it starts again below).
$lock = Join-Path $agentHome 'runner.lock'
if (Test-Path $lock) {
  try {
    $runner = [int](Get-Content $lock -Raw | ConvertFrom-Json).pid
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$runner" -ErrorAction SilentlyContinue
    if ($proc -and $proc.CommandLine -match 'run\.js') { Stop-Process -Id $runner -Force; Write-Host 'Stopped the running agent.' }
  } catch {}
}

# Download and unzip in a temporary folder that is always removed. The
# agent's packages (node_modules) are kept across updates.
function Install-Folder($zipName, $target, $test, $keep, $jsonName) {
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('job-board-' + [guid]::NewGuid())
  New-Item -ItemType Directory $tmp | Out-Null
  try {
    $zip = Join-Path $tmp 'download.zip'
    Invoke-WebRequest "$site/downloads/$zipName" -OutFile $zip -UseBasicParsing
    # The board publishes each zip's sha256 beside it: a download that doesn't
    # match is never unpacked.
    $want = ''
    try { $want = "$((Invoke-RestMethod "$site/downloads/$jsonName" -UseBasicParsing).sha256)" } catch {}
    $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($want -and $want -ne $got) { throw "The download ($zipName) doesn't match its checksum. Nothing was changed." }
    Expand-Archive $zip (Join-Path $tmp 'out')
    $src = Get-ChildItem (Join-Path $tmp 'out') -Directory | Select-Object -First 1
    if (-not $src -or -not (& $test $src.FullName)) { throw "The download ($zipName) isn't what it should be. Nothing was changed." }
    if (Test-Path $target) { Get-ChildItem $target -Force | Where-Object { $_.Name -ne $keep } | Remove-Item -Recurse -Force }
    else { New-Item -ItemType Directory $target | Out-Null }
    Copy-Item (Join-Path $src.FullName '*') $target -Recurse -Force
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
# Pairing: the board makes the keys once you press Connect on its page, so
# they never pass through the command or the clipboard.
$agentKey = "$env:JOB_BOARD_AGENT_KEY"
$extensionKey = "$env:JOB_BOARD_EXTENSION_KEY"
$pair = $null
if ($agentKey -notmatch $keyPattern -or $extensionKey -notmatch $keyPattern) {
  try { $pair = Invoke-RestMethod "$site/api/agent/pair" -Method Post -ContentType 'application/json' -Body '{}' }
  catch { Write-Host "The job board couldn't start pairing. Try again in a minute."; return }
  $approve = "$site/auto-apply?pair=$($pair.code)"
  Write-Host "Connect this computer on the job board: $approve"
  Write-Host "(code $($pair.code); the page opens by itself)"
  try { Start-Process $approve } catch {}
}

Write-Host "Downloading from $site ..."
Install-Folder 'job-board-agent.zip' $dir ${function:Test-Agent} 'node_modules' 'agent.json'
Install-Folder 'job-board-extension.zip' $extDir ${function:Test-Extension} '' 'extension.json'
@{ portal = $site } | ConvertTo-Json -Compress | Set-Content (Join-Path $extDir 'board.json') -Encoding ASCII

# Use npm.cmd so Windows's default script policy doesn't block npm.ps1.
$npm = if (Get-Command npm.cmd -ErrorAction SilentlyContinue) { 'npm.cmd' } else { 'npm' }
Write-Host 'Installing (a minute or two; its browser is about 150 MB the first time) ...'
Push-Location $dir
try {
  & $npm install --omit=dev --no-audit --no-fund --loglevel=error | Out-Null
  if ($LASTEXITCODE) { throw "npm install failed. Run $npm install in $dir to see why." }
  & $npm run setup --silent | Out-Null
  if ($LASTEXITCODE) { throw "The agent's browser didn't install. Run $npm run setup in $dir to see why." }
} finally {
  Pop-Location
}

if ($pair) {
  Write-Host 'Waiting for you to press Connect on the job board ...'
  $until = (Get-Date).AddMinutes([int]$pair.minutes)
  $keys = $null
  while (-not $keys) {
    try {
      $r = Invoke-WebRequest "$site/api/agent/pair/claim" -Method Post -ContentType 'application/json' -Body (@{ secret = $pair.secret } | ConvertTo-Json -Compress) -UseBasicParsing
      if ($r.StatusCode -eq 200) { $keys = $r.Content | ConvertFrom-Json }
    } catch {
      $status = 0
      if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
      if ($status -eq 404) { Write-Host 'The pairing expired. Run the command again.'; return }
      if ($status -eq 403 -or $status -eq 429) {
        $why = 'The job board refused.'
        try { $why = ($_.ErrorDetails.Message | ConvertFrom-Json).error } catch {}
        Write-Host $why; return
      }
    }
    if (-not $keys) {
      if ((Get-Date) -gt $until) { Write-Host 'Nobody pressed Connect in time. Run the command again.'; return }
      Start-Sleep -Seconds 3
    }
  }
  $agentKey = $keys.agent
  $extensionKey = $keys.extension
  Write-Host 'Connected.'
}

# Settings: the keys and choices from the board; any other setting stays.
New-Item -ItemType Directory -Force $agentHome | Out-Null
$configPath = Join-Path $agentHome 'config.json'
$config = [ordered]@{}
if (Test-Path $configPath) {
  try { (Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $config[$_.Name] = $_.Value } } catch {}
}
$config['portalUrl'] = $site
$config['agentToken'] = $agentKey
$config['extensionToken'] = $extensionKey
$config['extensionDir'] = $extDir
$config['accounts'] = "$env:JOB_BOARD_ACCOUNTS" -ne 'false'
if ($env:JOB_BOARD_HEADLESS -match '^(true|false)$') { $config['headless'] = $env:JOB_BOARD_HEADLESS -eq 'true' }
if ($env:JOB_BOARD_TAILOR -match '^(off|ask|honest|aggressive)$') { $config['tailor'] = $env:JOB_BOARD_TAILOR }
elseif (-not $config.Contains('tailor')) { $config['tailor'] = 'off' }
if (-not $config.Contains('drafts')) { $config['drafts'] = $true }
[IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding $false))
Remove-Item Env:JOB_BOARD_AGENT_KEY, Env:JOB_BOARD_EXTENSION_KEY -ErrorAction SilentlyContinue

if ("$env:JOB_BOARD_NO_START" -eq '1') { Write-Host "Done: $dir"; return }
Push-Location $dir
try { & node startup.js on | Out-Null } finally { Pop-Location }
Start-Process (Get-Command node).Source -ArgumentList ('"' + (Join-Path $dir 'run.js') + '"') -WorkingDirectory $dir -WindowStyle Minimized
Write-Host 'Done: the apply agent is running (minimized) and starts whenever you sign in.'
Write-Host "To stop it for good: $npm run startup:off in $dir, or disconnect it in the board's Settings."
}
