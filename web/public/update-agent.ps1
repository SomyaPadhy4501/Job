# Updates the Job Board apply agent on this computer (Windows), when it has
# one and the job board has a newer version.
#
#   irm https://job-two-xi.vercel.app/update-agent.ps1 | iex
#
# The extension's updater and installer run this at their end, so one update
# command keeps both current. It finds the agent (the running one's folder,
# from runner.lock; else Downloads\job-board-agent), compares its version with
# the board's /downloads/agent.json and, when it's older, runs the board's
# agent installer with the keys already in %USERPROFILE%\.jobboard-agent\
# config.json (no pairing; the keys stay on this computer). That installer
# stops the agent, checks each download's checksum, updates the agent and the
# extension beside it, and starts it again. No agent here, no keys yet, or a
# git checkout: nothing changes. JOBBOARD_AGENT_HOME picks another settings
# folder. Nothing is sent anywhere but the job board the agent uses.

# Its own scope: irm | iex runs a script in your session, and nothing here
# (variables, error preference) should stay behind in it.
& {
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$agentHome = if ($env:JOBBOARD_AGENT_HOME) { $env:JOBBOARD_AGENT_HOME } else { Join-Path $HOME '.jobboard-agent' }
$configPath = Join-Path $agentHome 'config.json'
# No apply agent on this computer: nothing to do, and nothing said.
if (-not (Test-Path $configPath)) { return }
try { $config = Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json }
catch { Write-Host "Apply agent: couldn't read $configPath, so it wasn't updated."; return }

$keyPattern = '^jbt_[A-Za-z0-9_-]{43}$'
if ("$($config.agentToken)" -notmatch $keyPattern -or "$($config.extensionToken)" -notmatch $keyPattern) {
  Write-Host "Apply agent: not connected yet, so it wasn't updated. Use the install command on the board's Auto-apply page."; return
}
# The agent's own board: its keys belong there.
$site = "$($config.portalUrl)".TrimEnd('/')
if (-not $site) { $site = if ($env:JOB_BOARD_SITE) { $env:JOB_BOARD_SITE } else { 'https://job-two-xi.vercel.app' } }
if ($site -notmatch '^(https://|http://localhost:|http://127\.0\.0\.1:)') {
  Write-Host "Apply agent: its board address isn't https, so it wasn't updated."; return
}

function Test-Agent($path) {
  $p = Join-Path $path 'package.json'
  if (-not (Test-Path $p)) { return $false }
  try { return (Get-Content $p -Raw -Encoding UTF8 | ConvertFrom-Json).name -eq 'jobboard-agent' } catch { return $false }
}
function In-Checkout($path) {
  $d = $path
  while ($d) {
    if (Test-Path (Join-Path $d '.git')) { return $true }
    $parent = Split-Path $d -Parent
    if ($parent -eq $d) { break }
    $d = $parent
  }
  return $false
}

# Where it is: the running agent's folder (its command line names run.js by
# its full path), else the installer's folder.
$dir = $null
$lock = Join-Path $agentHome 'runner.lock'
if (Test-Path $lock) {
  try {
    $runner = [int](Get-Content $lock -Raw | ConvertFrom-Json).pid
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$runner" -ErrorAction SilentlyContinue
    if ($proc -and $proc.CommandLine -match '([A-Za-z]:\\[^"]*?)\\run\.js') { $dir = $matches[1] }
  } catch {}
}
if (-not $dir -or -not (Test-Agent $dir)) { $dir = Join-Path (Join-Path $HOME 'Downloads') 'job-board-agent' }
if (-not (Test-Agent $dir)) { return }
if (In-Checkout $dir) { Write-Host "Apply agent: $dir is in a git checkout. Run git pull there instead."; return }

$current = "$((Get-Content (Join-Path $dir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version)"
$latest = ''
try { $latest = "$((Invoke-RestMethod "$site/downloads/agent.json" -UseBasicParsing).version)" } catch {}
$newer = $false
try { $newer = $latest -and ([version]$latest -gt [version]$current) } catch {}
if (-not $newer) { Write-Host "Apply agent: $current is up to date."; return }

Write-Host "Apply agent: updating $current -> $latest ..."
# The board's own installer, given this agent's keys and settings (as the
# agent's autoUpdate does). Its environment is put back afterwards.
$set = [ordered]@{
  JOB_BOARD_SITE = $site
  JOB_BOARD_DIR = $dir
  JOB_BOARD_AGENT_KEY = "$($config.agentToken)"
  JOB_BOARD_EXTENSION_KEY = "$($config.extensionToken)"
  JOB_BOARD_ACCOUNTS = if ($config.accounts -eq $true) { 'true' } else { 'false' }
}
$saved = @{}
foreach ($k in $set.Keys) {
  $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
  [Environment]::SetEnvironmentVariable($k, $set[$k], 'Process')
}
try {
  Invoke-RestMethod "$site/install-agent.ps1" -UseBasicParsing | Invoke-Expression
} catch {
  Write-Host "Apply agent: the update didn't finish ($($_.Exception.Message)). Run the install command from the board's Auto-apply page."
} finally {
  foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
}
}
