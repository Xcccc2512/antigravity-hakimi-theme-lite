param(
  [switch]$Purge
)

$ErrorActionPreference = "SilentlyContinue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ThemeRoot = Split-Path -Parent $ScriptDir
$Port = if ($env:HAKIMI_PORT) { $env:HAKIMI_PORT } else { "19829" }

# 1. Restore live Antigravity DOM immediately before stopping companion (bypass system proxy for 127.0.0.1)
try {
  $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/api/cleanup-dom")
  $req.Method = "POST"
  $req.ContentType = "application/json"
  $req.Timeout = 2000
  $req.Proxy = New-Object System.Net.WebProxy
  $bytes = [System.Text.Encoding]::UTF8.GetBytes("{}")
  $req.ContentLength = $bytes.Length
  $st = $req.GetRequestStream()
  $st.Write($bytes, 0, $bytes.Length)
  $st.Close()
  $resp = $req.GetResponse()
  $resp.Close()
  Write-Host "[Hakimi] 已即时还原运行中的 Antigravity 原生界面。" -ForegroundColor Cyan
} catch {}

# 2. Remove Startup & Desktop shortcuts
$StartupLnk = Join-Path ([Environment]::GetFolderPath("Startup")) "Antigravity Hakimi Theme.lnk"
$DesktopLnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Antigravity (哈基米主题).lnk"

if (Test-Path $StartupLnk) { Remove-Item $StartupLnk -Force; Write-Host "Removed: $StartupLnk" }
if (Test-Path $DesktopLnk) { Remove-Item $DesktopLnk -Force; Write-Host "Removed: $DesktopLnk" }

# 3. Stop floating-pet-win & loop-companion
Get-Process -Name "floating-pet-win" -ErrorAction SilentlyContinue |
  ForEach-Object {
    Stop-Process -Id $_.Id -Force
    Write-Host ("Stopped Hakimi floating pet PID=" + $_.Id)
  }

Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*loop-companion.mjs*' } |
  ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force
    Write-Host ("Stopped Hakimi companion PID=" + $_.ProcessId)
  }

Start-Sleep -Milliseconds 500

# 4. Clean WebView2 user-data cache & compiled exe & temp update folders
$WebViewCache = Join-Path ([Environment]::GetFolderPath("LocalApplicationData")) "AntigravityHakimiPet"
if (Test-Path $WebViewCache) {
  Remove-Item $WebViewCache -Recurse -Force
  Write-Host "Removed WebView2 cache: $WebViewCache"
}
$PetExe = Join-Path $ScriptDir "floating-pet-win.exe"
if (Test-Path $PetExe) { Remove-Item $PetExe -Force }
$PetSha = Join-Path $ScriptDir ".floating-pet-win.sha256"
if (Test-Path $PetSha) { Remove-Item $PetSha -Force }
$PetPid = Join-Path $ScriptDir "floating-pet.pid"
if (Test-Path $PetPid) { Remove-Item $PetPid -Force }
Get-ChildItem -Path ([System.IO.Path]::GetTempPath()) -Filter "hakimi-update-*" -Directory -ErrorAction SilentlyContinue |
  ForEach-Object { Remove-Item $_.FullName -Recurse -Force }

# 5. Optional full purge of theme directory
if ($Purge -and (Test-Path (Join-Path $ThemeRoot "gemini-loop\loop-companion.mjs"))) {
  Start-Process -FilePath "cmd.exe" -ArgumentList "/c ping 127.0.0.1 -n 2 >nul & rmdir /s /q `"$ThemeRoot`"" -WindowStyle Hidden
  Write-Host "[Hakimi] 已彻底卸载，将在 1 秒后删除主题目录: $ThemeRoot" -ForegroundColor Yellow
} else {
  Write-Host "[Hakimi] 已还原 Antigravity 原生界面、移除自启/快捷方式/WebView2 缓存并停止后台服务（本地文件已保留）。" -ForegroundColor Yellow
}
