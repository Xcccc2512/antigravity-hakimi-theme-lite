param(
  [switch]$CompanionOnly,
  [switch]$ForceRelaunch,
  [switch]$Restart
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$CompanionJs = Join-Path $ScriptDir "loop-companion.mjs"
$RelaunchJs = Join-Path $ScriptDir "relaunch-antigravity-themed.mjs"
$OutLog = Join-Path $ScriptDir "companion.log"
$ErrLog = Join-Path $ScriptDir "companion.err.log"
$Port = if ($env:HAKIMI_PORT) { $env:HAKIMI_PORT } else { "19829" }
$HealthUrl = "http://127.0.0.1:$Port/health"

# 1. Verify Node.js 22+ (refresh Machine+User PATH and check common Windows install locations for Startup/wscript shells)
$machPath = [Environment]::GetEnvironmentVariable("Path", "Machine")
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$mergedPath = (@($env:Path, $userPath, $machPath) | Where-Object { $_ }) -join ";"
if ($mergedPath) { $env:Path = $mergedPath }

$NodeBin = ""
$NodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  $NodeCmd = Get-Command node -ErrorAction SilentlyContinue
}
if ($NodeCmd -and $NodeCmd.Source -and (Test-Path $NodeCmd.Source)) {
  $NodeBin = $NodeCmd.Source
} else {
  $nodeCandidates = @(
    (Join-Path $env:ProgramFiles "nodejs\node.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "nodejs\node.exe"),
    (Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe"),
    (Join-Path $env:LOCALAPPDATA "Programs\DevCLI\node\node.exe"),
    (Join-Path $env:USERPROFILE ".volta\bin\node.exe"),
    (Join-Path $env:APPDATA "nvm\current\node.exe"),
    (Join-Path $env:LOCALAPPDATA "fnm_multishells\node.exe")
  )
  foreach ($cand in $nodeCandidates) {
    if ($cand -and (Test-Path $cand)) {
      $NodeBin = $cand
      break
    }
  }
}
if (-not $NodeBin) {
  $msg = "[ERROR] 未检测到 Node.js，请先安装 Node.js 22+ (https://nodejs.org)"
  Write-Host $msg -ForegroundColor Red
  try { Add-Content -Path $ErrLog -Value $msg -Encoding UTF8 } catch {}
  exit 1
}
$NodeVerRaw = (& $NodeBin -v).Trim()
if ($NodeVerRaw -match '^v(\d+)\.') {
  $Major = [int]$Matches[1]
  if ($Major -lt 22) {
    $msg = "[ERROR] 当前 Node.js 版本为 $NodeVerRaw，需要 Node.js 22+ 以支持内置 WebSocket (https://nodejs.org)"
    Write-Host $msg -ForegroundColor Red
    try { Add-Content -Path $ErrLog -Value $msg -Encoding UTF8 } catch {}
    exit 1
  }
}

function Get-CompanionHealth {
  try {
    # Bypass Windows system/VPN proxy strictly for 127.0.0.1 health checks
    $req = [System.Net.HttpWebRequest]::Create($HealthUrl)
    $req.Method = "GET"
    $req.Timeout = 1800
    $req.ReadWriteTimeout = 1800
    $req.Proxy = New-Object System.Net.WebProxy
    $resp = $req.GetResponse()
    try {
      $sr = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
      $txt = $sr.ReadToEnd()
      $sr.Close()
      if ($txt) { return ($txt | ConvertFrom-Json) }
    } finally {
      $resp.Close()
    }
  } catch {}
  return $null
}

function Stop-HakimiCompanion {
  try {
    Get-Process -Name "floating-pet-win" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  } catch {}
  try {
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -like '*loop-companion.mjs*' } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  } catch {}
  Start-Sleep -Milliseconds 350
}

function Start-CompanionDetached {
  # Forward current session proxy/cert/Antigravity env vars across WMI Win32_Process.Create
  # (WmiPrvSE.exe otherwise drops all active shell/session proxy variables!)
  $forwardKeys = @(
    "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy",
    "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
    "AGY_PROXY_URL", "AGY_PROXY_STRICT_SSL", "AGY_CA_CERT",
    "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "ANTIGRAVITY_BIN", "HAKIMI_PORT"
  )
  $envMap = @{}
  foreach ($k in $forwardKeys) {
    $v = [Environment]::GetEnvironmentVariable($k, "Process")
    if (-not $v) { $v = [Environment]::GetEnvironmentVariable($k, "User") }
    if (-not $v) { $v = [Environment]::GetEnvironmentVariable($k, "Machine") }
    if ($v) { $envMap[$k] = [string]$v }
  }
  $envB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes(($envMap | ConvertTo-Json -Compress)))

  # Use Win32_Process.Create so loop-companion.mjs runs in WMI's process tree, completely outside
  # any parent Windows Job Object (survives terminal close, IDE task runner exit, or wrapper exit).
  $bootCode = "const fs=require('node:fs'),{spawn}=require('node:child_process');let o='ignore',e='ignore';try{o=fs.openSync(process.argv[2],'w')}catch{}try{e=fs.openSync(process.argv[3],'w')}catch{}const env={...process.env};try{Object.assign(env,JSON.parse(Buffer.from(process.argv[5]||'e30=','base64').toString('utf8')))}catch{}const c=spawn(process.execPath,[process.argv[1]],{cwd:process.argv[4],env,detached:true,windowsHide:true,stdio:['ignore',o,e]});c.unref();if(typeof o==='number'){try{fs.closeSync(o)}catch{}}if(typeof e==='number'){try{fs.closeSync(e)}catch{}}process.exit(0);"
  $cmdLine = '"' + $NodeBin + '" -e "' + $bootCode + '" "' + $CompanionJs + '" "' + $OutLog + '" "' + $ErrLog + '" "' + $ScriptDir + '" "' + $envB64 + '"'
  try {
    $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly
    $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
      CommandLine = $cmdLine
      CurrentDirectory = $ScriptDir
      ProcessStartupInformation = $startup
    } -ErrorAction Stop
    if ($res -and $res.ReturnValue -eq 0) {
      return
    }
  } catch {}

  # Fallback when WMI Win32_Process.Create is restricted by system policy
  Start-Process -FilePath $NodeBin `
    -ArgumentList @('"' + $CompanionJs + '"') `
    -WorkingDirectory $ScriptDir `
    -WindowStyle Hidden `
    -RedirectStandardOutput $OutLog `
    -RedirectStandardError $ErrLog | Out-Null
}

if ($Restart) {
  Write-Host "[Hakimi] 正在重启主题与桌宠后台服务..." -ForegroundColor Cyan
  Stop-HakimiCompanion
}

# 2. Start loop-companion.mjs hidden in background if not running
$Health = Get-CompanionHealth
if (-not $Health) {
  Write-Host "[Hakimi] 启动主题与桌宠后台服务 (Node $NodeVerRaw)..." -ForegroundColor Cyan
  Start-CompanionDetached

  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 200
    $Health = Get-CompanionHealth
    if ($Health) { break }
  }
  if (-not $Health) {
    Write-Host "[ERROR] 后台服务启动超时，请查看日志: $ErrLog" -ForegroundColor Red
    exit 1
  }
}

Write-Host ("[Hakimi] 服务就绪 v{0} | 模式: {1} | CDP: {2}" -f $Health.version, $Health.petHostMode, $Health.cdpConnected) -ForegroundColor Green

if ($CompanionOnly) {
  exit 0
}

# 3. Smart-launch or force-relaunch Antigravity with live CDP check (never trust stale /health cdpConnected after a recent quit!)
if ($ForceRelaunch) {
  Write-Host "[Hakimi] 正在以主题模式重启 Antigravity..." -ForegroundColor Cyan
  & $NodeBin $RelaunchJs
} else {
  Write-Host "[Hakimi] 正在以主题模式启动/聚焦 Antigravity..." -ForegroundColor Cyan
  & $NodeBin $RelaunchJs --smart
}
if ($LASTEXITCODE -ne 0) {
  Write-Host "[WARN] 未自动找到 Antigravity.exe，可设置环境变量 ANTIGRAVITY_BIN 指向其路径后重试。" -ForegroundColor Yellow
  exit $LASTEXITCODE
}
Write-Host "[Hakimi] 完成！主题壁纸与哈基米桌宠将在几秒内自动挂载。" -ForegroundColor Green
