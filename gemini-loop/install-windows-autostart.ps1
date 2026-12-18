param(
  [switch]$ShortcutOnly
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SilentVbs = Join-Path $ScriptDir "start-windows-silent.vbs"
$Wsh = New-Object -ComObject WScript.Shell

$StartupDir = [Environment]::GetFolderPath("Startup")
$StartupLnk = Join-Path $StartupDir "Antigravity Hakimi Theme.lnk"

# 1. Windows Startup shortcut (skip or remove when -ShortcutOnly is specified for zero background autostart)
if ($ShortcutOnly) {
  if (Test-Path $StartupLnk) {
    Remove-Item -Force $StartupLnk -ErrorAction SilentlyContinue
    Write-Host "[Hakimi] 已移除开机自启快捷方式（按需启动模式）" -ForegroundColor Yellow
  }
} else {
  $sc1 = $Wsh.CreateShortcut($StartupLnk)
  $sc1.TargetPath = "wscript.exe"
  $sc1.Arguments = "//B //Nologo `"$SilentVbs`" -CompanionOnly"
  $sc1.WorkingDirectory = $ScriptDir
  $sc1.Description = "Antigravity Hakimi Theme & Pet Companion"
  $sc1.Save()
  Write-Host "[Hakimi] 已安装 Windows 开机静默自启: $StartupLnk" -ForegroundColor Green
}

# 2. Create Desktop shortcut for 1-click themed Antigravity launch (works with or without Startup autostart)
$DesktopDir = [Environment]::GetFolderPath("Desktop")
$DesktopLnk = Join-Path $DesktopDir "Antigravity (哈基米主题).lnk"
$sc2 = $Wsh.CreateShortcut($DesktopLnk)
$sc2.TargetPath = "wscript.exe"
$sc2.Arguments = "//B //Nologo `"$SilentVbs`""
$sc2.WorkingDirectory = $ScriptDir
$sc2.Description = "一键同时启动 Antigravity、4K 动态壁纸与哈基米桌宠"

# Use Antigravity.exe icon if installed in standard path or ANTIGRAVITY_BIN
$IconCandidates = @(
  $env:ANTIGRAVITY_BIN,
  ([Environment]::GetEnvironmentVariable("ANTIGRAVITY_BIN", "User")),
  (Join-Path $env:LOCALAPPDATA "Programs\Antigravity\Antigravity.exe"),
  (Join-Path $env:LOCALAPPDATA "Antigravity\Antigravity.exe"),
  (Join-Path $env:ProgramFiles "Antigravity\Antigravity.exe")
)
foreach ($cand in $IconCandidates) {
  if ($cand -and (Test-Path $cand)) {
    $sc2.IconLocation = "$cand,0"
    break
  }
}
$sc2.Save()
Write-Host "[Hakimi] 已创建桌面一键主题快捷方式: $DesktopLnk" -ForegroundColor Green

if ($ShortcutOnly) {
  Write-Host "[Hakimi] 完成！已配置为无开机自启、按需启动模式：双击桌面快捷方式即可同时启动 Antigravity 与哈基米主题（建议在桌宠设置中开启「随 Antigravity 退出自动关闭」）。" -ForegroundColor Cyan
} else {
  Write-Host "[Hakimi] 正在立即启动后台服务..." -ForegroundColor Cyan
  & (Join-Path $ScriptDir "start-windows.ps1") -CompanionOnly
}
