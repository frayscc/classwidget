param(
    [Parameter(Mandatory)][string]$Plan,
    [Parameter(Mandatory)][ValidateSet("sample","compose")][string]$Stage
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
$scenes = Get-Content -LiteralPath $Plan -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($scene in $scenes) {
    $wall = [Drawing.Bitmap]::FromFile($scene.wallpaper)
    try {
        if ($wall.Width -ne 1920 -or $wall.Height -ne 1080) { throw "Expected a 1920x1080 wallpaper." }
        $area = [Drawing.Rectangle]::new($scene.x, $scene.y, $scene.w, $scene.h)
        $canvas = $wall.Clone($area, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
        try {
            if ($Stage -eq "sample") {
                foreach ($card in $scene.cards) {
                    $region = [Drawing.Rectangle]::new($card.x, $card.y, $card.w, $card.h)
                    if (-not ([Drawing.Rectangle]::new(0, 0, $scene.w, $scene.h)).Contains($region)) {
                        throw "Card outside preview: $($card.id)"
                    }
                    $sample = $canvas.Clone($region, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
                    try { $sample.Save($card.sample, [Drawing.Imaging.ImageFormat]::Png) }
                    finally { $sample.Dispose() }
                }
            } else {
                $g = [Drawing.Graphics]::FromImage($canvas)
                try {
                    foreach ($card in $scene.cards) {
                        $img = [Drawing.Bitmap]::FromFile($card.file)
                        try { $g.DrawImageUnscaled($img, [int]$card.x, [int]$card.y) }
                        finally { $img.Dispose() }
                    }
                } finally { $g.Dispose() }
                $canvas.Save($scene.file, [Drawing.Imaging.ImageFormat]::Png)
            }
        } finally { $canvas.Dispose() }
    } finally { $wall.Dispose() }
}
