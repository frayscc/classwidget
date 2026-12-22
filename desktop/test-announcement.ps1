# Run only from test-phase10.mjs against its disposable Windows host.
param([int]$HostProcess, [ValidateSet("confirm","close","absent","timeout","tray")][string]$Action)
$ErrorActionPreference = "Stop"
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class TestBanner {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    public static extern IntPtr FindWindow(string name,string title);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out Rect rect);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h,int index);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint msg,IntPtr wp,IntPtr lp);
}
"@
# Keep both GetClientRect and PostMessage in the host's physical-pixel space.
# The PowerShell process exits after this command. No system DPI change.
if ([TestBanner]::SetThreadDpiAwarenessContext([IntPtr](-4)) -eq [IntPtr]::Zero) { throw "Cannot match host DPI context" }
function Test-WindowOwner([IntPtr]$Handle) {
    $owner=0
    [void][TestBanner]::GetWindowThreadProcessId($Handle,[ref]$owner)
    return ($HostProcess -and $owner -eq $HostProcess)
}
if ($Action -eq 'tray') {
    $target = [TestBanner]::FindWindow('ClassWidgetDesktopHost','ClassWidget')
    if (!(Test-WindowOwner $target)) { throw "Fixture host missing" }
    [void][TestBanner]::PostMessage($target,32770,[IntPtr]((420 -shl 16) -bor 24),[IntPtr]123)
    for ($i=0;$i -lt 50;$i++){
        Start-Sleep -Milliseconds 60
        $menu = [TestBanner]::FindWindow('Vitrine.Flyout','Vitrine menu')
        if ((Test-WindowOwner $menu) -and ![TestBanner]::IsWindowVisible($menu)) {break}
    }
    if (!(Test-WindowOwner $menu) -or [TestBanner]::IsWindowVisible($menu)) {throw "No isolated tray flyout"}
    Start-Sleep -Milliseconds 200
    foreach($key in 36,39,36,13) {
        if (!(Test-WindowOwner $menu)){throw "Fixture flyout closed"}
        [void][TestBanner]::PostMessage($menu,256,[IntPtr]$key,[IntPtr]0)
    }
    Start-Sleep -Milliseconds 700
    exit 0
}
$window = [TestBanner]::FindWindow('ClassWidget.ClassAnnouncement','ClassWidget · 重要通知')
if ($Action -eq 'absent') {
    if ($window -ne [IntPtr]::Zero) { throw "Unexpected banner" }
    exit 0
}
$owner=0
[void][TestBanner]::GetWindowThreadProcessId($window,[ref]$owner)
if (!$HostProcess -or $owner -ne $HostProcess -or [TestBanner]::IsWindowVisible($window)) {throw "Fixture banner is missing hwnd=$window owner=$owner fixture=$HostProcess"}
if (([TestBanner]::GetWindowLong($window,-20) -band 0x08000000) -eq 0 -or [TestBanner]::GetForegroundWindow() -eq $window) {throw "Banner can activate"}
if ($Action -eq 'timeout') {
    $timer=[Diagnostics.Stopwatch]::StartNew()
    while ([TestBanner]::IsWindow($window) -and $timer.Elapsed.TotalSeconds -lt 18) {
        Start-Sleep -Milliseconds 80
    }
    if ($timer.Elapsed.TotalSeconds -lt 9 -or [TestBanner]::IsWindow($window)) { throw "Unexpected dismissal after $($timer.Elapsed.TotalSeconds) seconds" }
    exit 0
}
$rect = [TestBanner+Rect]::new()
if (![TestBanner]::GetClientRect($window,[ref]$rect)) {throw "Cannot read fixture banner"}
$scale = [TestBanner]::GetDpiForWindow($window)/96.0
$right = if ($Action -eq 'confirm') {148} else {44}
$xy = ([int](31*$scale) -shl 16) -bor ($rect.Right - [int]($right*$scale))
foreach ($msg in 513,514) {
    if (![TestBanner]::PostMessage($window,$msg,[IntPtr]::Zero,[IntPtr]$xy)){throw "Could not exercise banner button"}
}
