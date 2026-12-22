#requires -Version 5.1
# Preview by default. Run after exiting the old client. Never recurse into user data.
[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$DataDir = $env:CLASSWIDGET_DATA_DIR,
    [switch]$Apply
)
$ErrorActionPreference = 'Stop'
if (-not $DataDir) { $DataDir = Join-Path $env:APPDATA 'ClassWidgetDesktop' }
if ($DataDir -notmatch '^[A-Za-z]:[\\/]') { throw '请指定本机数据目录的绝对路径。' }
$known = @{
    'decoder.onnx' = @('fb57eff934f18082f9e8af8bc217b2ec296d2ea763ad3f2907a7486ef51f7712', '3cc2e08a96610d7ea1b227398e97cdbbe0414499741d3aec0b8113db2a2ab251')
    'encoder.onnx' = @('85e9b4c4a23e1464070fc72701d21a84b5df55aa182db3e5a24a33bed6cb831f', 'f2de9a761a85e5ddd125dee6e05bad1c7ee92c11b83b4d775dab216a6aa41379')
    'lexicon-en-us.txt' = @('8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a')
    'lexicon.txt' = @('c94b049d970e971acdc2a7e5e7b23ca594222a9d640e417c711f2ad1e7bb7d46')
    'tokens.txt' = @('ce98c1afc5f7a20c2484dffdd68a1fff0a4a2cc707328833750c4476c37cdbda')
    'variant.txt' = @('1640fc5b5b9ac653d67c8222164f87ab9cc0625e70a7c3ba87a7de7373321475', 'f91ad9eb4c774b04b1a7f20b8c1ecaf4d33e2cd69bdf560098abce5a94eb76ec')
    'vocoder.onnx' = @('bcb3b970e384161c4d634f0bb9e999ff1c471b34c9bc0b1049a5014065ed3cc0')
}
function Test-ClassWidgetRegularPath([System.IO.FileSystemInfo]$Item) {
    return ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0
}
$root = [IO.Path]::GetFullPath($DataDir)
foreach ($part in @($root, (Join-Path $root 'speech'), (Join-Path $root 'speech\models'))) {
    if (!(Test-Path -LiteralPath $part -PathType Container)) { Write-Output '未找到旧语音模型目录。'; return }
    if (!(Test-ClassWidgetRegularPath (Get-Item -LiteralPath $part -Force))) { throw '检测到链接或重解析点，已停止。' }
}
$models = (Resolve-Path -LiteralPath (Join-Path $root 'speech\models')).ProviderPath
$total = 0L
$count = 0
foreach ($dir in Get-ChildItem -LiteralPath $models -Directory -Force) {
    if ($dir.Name -cnotmatch '^[0-9a-f]{64}(\.part)?$' -or !(Test-ClassWidgetRegularPath $dir)) { continue }
    foreach ($name in $known.Keys) {
        $file = Join-Path $dir.FullName $name
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { continue }
        $item = Get-Item -LiteralPath $file -Force
        if (!(Test-ClassWidgetRegularPath $item)) { continue }
        if ($known[$name] -notcontains (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash) {
            Write-Output "保留未匹配文件 $file"
            continue
        }
        $bytes = $item.Length
        if ($Apply) {
            if (!$PSCmdlet.ShouldProcess($file, '移除旧版语音模型文件')) { continue }
            Remove-Item -LiteralPath $file -ErrorAction Stop
        }
        Write-Output $file
        $total += $bytes
        $count++
    }
}
$mode = if ($Apply) { '已清理' } else { '预览，尚未删除。匹配' }
Write-Output ("{0} {1} 个模型文件，合计 {2:N1} MiB。" -f $mode,$count,($total / 1MB))
