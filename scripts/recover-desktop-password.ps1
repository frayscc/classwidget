[CmdletBinding()]
param([string]$DataDirectory = (Join-Path $env:APPDATA 'ClassWidgetDesktop'))
$ErrorActionPreference='Stop'
if (Get-Process ClassWidget,ClassWidgetDesktop,vitrine -ErrorAction SilentlyContinue) {
    throw '请先退出所有 Vitrine/ClassWidget 进程。忘记密码时可由受信任的 Windows 账户用任务管理器结束本应用；本脚本不终止任何进程。'
}
$profile = [IO.Path]::GetFullPath($DataDirectory)
$credential = Join-Path $profile 'security.phc'
if (-not (Test-Path -LiteralPath $credential)) { throw '没有现有凭证可恢复。请检查是否选择了正确的数据目录。' }
Write-Host "将备份并重置此目录的管理员凭证：$profile"
Write-Host '课表、布局、组件和软件设置保持原样。该操作依赖受信任的 Windows 本地账户权限，没有万能密码。'
if ((Read-Host '输入 RESET 确认离线恢复') -cne 'RESET') { return }
$backup = Join-Path $profile ('credential-backup-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $backup | Out-Null
Copy-Item -LiteralPath $credential -Destination (Join-Path $backup 'security.phc')
if ((Get-FileHash -LiteralPath $credential).Hash -ne (Get-FileHash -LiteralPath (Join-Path $backup 'security.phc')).Hash) { throw '凭证备份校验失败，未重置。' }
Remove-Item -LiteralPath $credential
Write-Host '备份校验完成。下次启动请重新设置管理员密码；不会恢复旧的解锁会话。'
