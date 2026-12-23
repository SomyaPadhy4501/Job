# Installs the Job Board extension (Windows: Chrome, Edge or Brave).
#
#   irm https://job-two-xi.vercel.app/install-extension.ps1 | iex
#
# Downloads the extension, unzips it into Downloads\job-board-extension (the
# zip is deleted; only the folder is left), copies that folder's path to the
# clipboard and opens the browser's extensions page. Browsers don't let a
# script load an extension, so the board's Autofill page lists the clicks
# left (Developer mode, Load unpacked, pick the folder). Running it again updates
# the folder in place. It leaves board.json there, naming the board, so the
# extension connects to the board it came from. JOB_BOARD_DIR picks another folder, JOB_BOARD_BROWSER
# (chrome, edge, brave) another browser, JOB_BOARD_SITE another job board.
# Then, if this computer has the apply agent and the board has a newer one,
# it updates the agent too (update-agent.ps1, with the agent's own keys).
# Nothing else is changed, and nothing is sent anywhere.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$site = if ($env:JOB_BOARD_SITE) { $env:JOB_BOARD_SITE } else { 'https://job-two-xi.vercel.app' }
$dir = if ($env:JOB_BOARD_DIR) { $env:JOB_BOARD_DIR } else { Join-Path (Join-Path $HOME 'Downloads') 'job-board-extension' }
$name = 'Job Board Capture'

# The apply agent, if this computer has one, is updated too (update-agent.ps1:
# only when the board has a newer version).
function Update-JobBoardAgent {
  try { Invoke-RestMethod "$site/update-agent.ps1" -UseBasicParsing | Invoke-Expression }
  catch { Write-Host "Apply agent: not updated ($($_.Exception.Message))." }
}

if ($site -notmatch '^(https://|http://localhost:|http://127\.0\.0\.1:)') {
  Write-Host 'JOB_BOARD_SITE must start with https:// (or be localhost).'; return
}

function Test-Ours($path) {
  $m = Join-Path $path 'manifest.json'
  if (-not (Test-Path $m)) { return $false }
  try { return (Get-Content $m -Raw -Encoding UTF8 | ConvertFrom-Json).name -eq $name } catch { return $false }
}

# Never write over a folder that holds something else, or a git checkout.
if ((Test-Path $dir) -and (Get-ChildItem $dir -Force | Select-Object -First 1) -and -not (Test-Ours $dir)) {
  Write-Host "$dir already exists and isn't the extension. Nothing was changed."
  Write-Host 'Move it, or pick another folder with $env:JOB_BOARD_DIR.'
  return
}
if (Test-Path (Join-Path $dir '.git')) { Write-Host "$dir is a git checkout. Nothing was changed."; return }
# Already loaded from this folder in a browser? Then this run is an update.
$needle = '"' + $dir.Replace('\', '\\') + '"'
$loaded = $false
foreach ($root in @("$env:LOCALAPPDATA\Google\Chrome\User Data", "$env:LOCALAPPDATA\Microsoft\Edge\User Data", "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\User Data")) {
  if (-not (Test-Path $root)) { continue }
  $files = Get-ChildItem $root -Recurse -Depth 1 -Include 'Preferences', 'Secure Preferences' -File -ErrorAction SilentlyContinue
  if ($files | Select-String -SimpleMatch $needle -List -ErrorAction SilentlyContinue) { $loaded = $true }
}

# Download and unzip in a temporary folder that is always removed.
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("job-board-" + [guid]::NewGuid())
New-Item -ItemType Directory $tmp | Out-Null
try {
  Write-Host "Downloading from $site ..."
  $zip = Join-Path $tmp 'extension.zip'
  Invoke-WebRequest "$site/downloads/job-board-extension.zip" -OutFile $zip -UseBasicParsing
  Expand-Archive $zip (Join-Path $tmp 'out')
  $manifest = Get-ChildItem (Join-Path $tmp 'out') -Recurse -Depth 1 -Filter manifest.json | Select-Object -First 1
  if (-not $manifest -or -not (Test-Ours $manifest.DirectoryName)) {
    Write-Host "The download isn't the extension. Nothing was changed."; return
  }
  if (Test-Path $dir) { Get-ChildItem $dir -Force | Remove-Item -Recurse -Force } else { New-Item -ItemType Directory $dir | Out-Null }
  Copy-Item (Join-Path $manifest.DirectoryName '*') $dir -Recurse -Force
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
$version = (Get-Content (Join-Path $dir 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
# The board it came from: a fresh install connects there (extension 1.32.1+).
@{ portal = $site } | ConvertTo-Json -Compress | Set-Content (Join-Path $dir 'board.json') -Encoding ASCII

if ($loaded) {
  Write-Host "Updated to $version. It reloads itself within a minute."
  Update-JobBoardAgent
  return
}

# The browser: JOB_BOARD_BROWSER, else the first one installed.
$apps = [ordered]@{
  chrome = @('chrome', 'chrome://extensions', "$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")
  edge   = @('msedge', 'edge://extensions', "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")
  brave  = @('brave', 'brave://extensions', "$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe", "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe")
}
$browser = $env:JOB_BOARD_BROWSER
if (-not $apps.Contains("$browser")) {
  $browser = 'chrome'
  foreach ($b in $apps.Keys) { if ((Test-Path $apps[$b][2]) -or (Test-Path $apps[$b][3])) { $browser = $b; break } }
}
$page = $apps[$browser][1]

Set-Clipboard -Value $dir
try { Start-Process $apps[$browser][0] $page } catch { Write-Host "Open $page in your browser." }

# The next steps are on the board's Autofill page, under the command.
Write-Host "Done: $dir"
Update-JobBoardAgent
