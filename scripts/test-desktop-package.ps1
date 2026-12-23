[CmdletBinding()]
param([switch]$From0101)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
# Build the release script under unique test identities, even on an installed PC.
$id='ClassWidgetTest'+[guid]::NewGuid().ToString('N')
$fixture=Join-Path $projectRoot ".local\desktop\$id"
$target=Join-Path $fixture '安装 测试'
$stage=Join-Path $projectRoot 'desktop\dist\ClassWidget-0.10.2'
& node (Join-Path $PSScriptRoot 'verify-desktop-package.mjs')
if($LASTEXITCODE -ne 0){throw 'Windows package verification failed'}
$key="HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$id"
$runKey='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$shortcuts=Join-Path ([Environment]::GetFolderPath('Programs')) $id
New-Item -ItemType Directory -Path $fixture | Out-Null
$source=Join-Path $projectRoot 'desktop\installer\classwidget.nsi'
$script=Join-Path $fixture 'fixture.nsi'
$body=Get-Content -Raw -LiteralPath $source -Encoding utf8
# The fixture only installs files under a new GUID and never launches a host.
# Match only its own window class, just as we isolate its registry and shortcuts.
$body=$body.Replace('"ClassWidgetDesktopHost"',('"'+$id+'Host"'))
$body=$body.Replace('Uninstall\ClassWidget"', ('Uninstall\'+$id+'"')).Replace('$SMPROGRAMS\ClassWidget', ('$SMPROGRAMS\'+$id)).Replace('"ClassWidgetDesktop"',('"'+$id+'"')).Replace('$LOCALAPPDATA\Programs\ClassWidget', $target)
$body=$body.Replace('..\assets\',(Join-Path $projectRoot 'desktop\assets\')).Replace('..\LICENSE',(Join-Path $projectRoot 'desktop\LICENSE'))
if($body.Contains('"ClassWidgetDesktopHost"') -or $body.Contains('$LOCALAPPDATA\Programs\ClassWidget') -or $body.Contains('Uninstall\ClassWidget"') -or $body.Contains('$SMPROGRAMS\ClassWidget\') -or $body.Contains('"ClassWidgetDesktop"')){throw 'Fixture namespace isolation failed'}
$body | Set-Content -LiteralPath $script -Encoding utf8
& (Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe') /V2 /INPUTCHARSET UTF8 "/DSOURCE_DIR=$stage" "/DOUTPUT_DIR=$fixture" $script
if($LASTEXITCODE -ne 0){throw 'Fixture compile failed'}
$installer=Join-Path $fixture 'ClassWidget-0.10.2-Setup.exe'
$binary=Join-Path $target 'ClassWidget.exe'
$previous=Join-Path $projectRoot 'desktop\dist\ClassWidget-0.10.1'
if($From0101){
    $oldScript = Join-Path $fixture 'fixture-previous.nsi'
    $body.Replace('0.10.2','0.10.1') | Set-Content -LiteralPath $oldScript -Encoding utf8
    & (Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe') /V2 /INPUTCHARSET UTF8 "/DSOURCE_DIR=$previous" "/DOUTPUT_DIR=$fixture" $oldScript
    if($LASTEXITCODE -ne 0){throw 'Old fixture compile failed'}
    $oldInstaller=Join-Path $fixture 'ClassWidget-0.10.1-Setup.exe'
}
$expected=(Get-FileHash -LiteralPath (Join-Path $stage 'ClassWidget.exe')).Hash
try {
    foreach($mode in 'plain','background','other'){
        foreach($pass in 1..2){
            $isOld=$From0101 -and $pass -eq 1
            $setup=if($isOld){$oldInstaller}else{$installer}
            $expectedVersion=if($isOld){'0.10.1'}else{'0.10.2'}
            $expectedHash=if($isOld){(Get-FileHash (Join-Path $previous 'ClassWidget.exe')).Hash}else{$expected}
            $p=Start-Process -FilePath $setup -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
            if($p.ExitCode -ne 0 -or (Get-ItemProperty -LiteralPath $key).InstallLocation -ne $target){throw 'Unexpected installer result'}
            if((Get-ItemProperty -LiteralPath $key).DisplayVersion -ne $expectedVersion -or (Get-Item $binary).VersionInfo.ProductVersion -ne $expectedVersion){throw 'Wrong client version'}
            if((Get-FileHash -LiteralPath $binary).Hash -ne $expectedHash -or (Get-Item $binary).VersionInfo.ProductName -ne 'ClassWidget'){throw 'Payload mismatch'}
            if(-not (Test-Path -LiteralPath (Join-Path $shortcuts 'ClassWidget.lnk'))){throw 'Shortcut missing'}
            $packDir=Join-Path $target 'packs'
            $expectedPack=if($isOld){'teaching-0.10.0.vitrine'}else{'teaching-0.10.2.vitrine'}
            $sourceStage=if($isOld){$previous}else{$stage}
            $installedPacks=@(Get-ChildItem -LiteralPath $packDir -Filter '*.vitrine')
            if($installedPacks.Count -ne 1 -or $installedPacks[0].Name -ne $expectedPack){throw 'Unexpected teaching package list'}
            if((Get-FileHash $installedPacks[0].FullName).Hash -ne (Get-FileHash (Join-Path $sourceStage ("packs\$expectedPack"))).Hash){throw 'Pack checksum mismatch'}
            if(Test-Path -LiteralPath (Join-Path $target 'speech\cw-zipvoice.exe')){throw 'Legacy worker still installed'}
            if($pass -eq 2){
                foreach($file in $saved.Keys){if((Get-FileHash -LiteralPath $file).Hash -ne $saved[$file]){throw 'Upgrade modified data'}}
            }
            if($pass -eq 1){
                $saved=@{}
                foreach($fileName in 'layout.json','settings.json','campus-device.bin','security.phc','layout.json.bak'){
                    $file=Join-Path $target $fileName
                    Set-Content -LiteralPath $file -Value ([guid]::NewGuid().ToString())
                    $saved[$file]=(Get-FileHash -LiteralPath $file).Hash
                }
                New-Item -ItemType Directory -Force -Path (Join-Path $target 'speech') | Out-Null
                Set-Content -LiteralPath (Join-Path $target 'speech\cw-zipvoice.exe') -Value 'stub'
                foreach($old in 'school-calendar-0.2.2','countdown-0.2.2','schedule-0.2.4','teaching-0.5.0','teaching-0.5.1','teaching-0.5.2','teaching-0.5.3','teaching-0.5.4','teaching-0.5.5','teaching-0.6.0','teaching-0.6.1','teaching-0.7.0','teaching-0.7.1','teaching-0.8.0','teaching-0.9.0','teaching-0.9.1'){
                    Set-Content -LiteralPath (Join-Path $packDir "$old.vitrine") -Value 'legacy test stub'
                }
                if((Get-Item $runKey).GetValue($id)){throw 'Autostart enabled without consent'}
                Set-ItemProperty $runKey -Name $id -Value ('"'+$binary+'"')
                Set-Content -LiteralPath (Join-Path $target 'keep.txt') -Value 'preserve'
            }
        }
        if((Get-Item $runKey).GetValue($id) -ne ('"'+$binary+'" --background')){throw 'Autostart upgrade failed'}
        if($mode -eq 'plain'){Set-ItemProperty $runKey -Name $id -Value ('"'+$binary+'"')}
        if($mode -eq 'other'){Set-ItemProperty $runKey -Name $id -Value 'other-installation'}
        $p=Start-Process -FilePath (Join-Path $target 'Uninstall.exe') -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
        if($p.ExitCode -ne 0 -or (Test-Path $key) -or (Test-Path $binary) -or (Test-Path $shortcuts)){throw 'Uninstall failed'}
        if(Test-Path -LiteralPath $packDir){throw 'Teaching package left after uninstall'}
        if((Get-Content -LiteralPath (Join-Path $target 'keep.txt')) -ne 'preserve'){throw 'Unknown file lost'}
        $value=(Get-Item $runKey).GetValue($id)
        if($mode -eq 'other'){if($value -ne 'other-installation'){throw 'Unrelated startup command removed'}}
        elseif($value){throw 'Stale startup command'}
        Write-Output "PASS install, update and uninstall ($mode)"
    }
} finally {
    Remove-ItemProperty -LiteralPath $runKey -Name $id -ErrorAction SilentlyContinue
}
