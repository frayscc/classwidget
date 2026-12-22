$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$folder=(New-Item -ItemType Directory -Force '.local/phase21-delivery').FullName
$names=@("sail","peak","wind")
foreach($id in 0..2) {
 $gallery=(New-Item -ItemType Directory -Force -Path (Join-Path $folder ('daylight/'+$names[$id]))).FullName
 $bmp=[Drawing.Bitmap]::new(1554,660)
 $g=[Drawing.Graphics]::FromImage($bmp)
 $g.Clear([Drawing.Color]::White)
 $g.InterpolationMode=[Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
 $g.TextRenderingHint=[Drawing.Text.TextRenderingHint]::AntiAliasGridFit
 $font=[Drawing.Font]::new('Segoe UI',14,[Drawing.FontStyle]::Bold,[Drawing.GraphicsUnit]::Pixel)
 $brush=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(165,20,26,42))
 $i=0
 foreach($hr in 6,8,10,12,14,16,18,20,22,0,2,4) {
  $file=(Resolve-Path ".local/solar21/$id-$hr.png").Path
  Copy-Item -LiteralPath $file -Destination (Join-Path $gallery ("{0:00}.png" -f $hr))
  $scene=[Drawing.Bitmap]::FromFile($file)
  if ($scene.Width -ne 1920 -or $scene.Height -ne 1080) {throw "Review frame size changed"}
  $x=[int](($i%4)*390)
  $y=[int]([Math]::Floor($i/4)*222)
  $g.DrawImage($scene,$x,$y,384,216)
  $g.FillRectangle($brush,($x+12),($y+12),59,25)
  $g.DrawString(("{0:00}:00" -f $hr),$font,[Drawing.Brushes]::White,($x+21),($y+15))
  $scene.Dispose()
  $i++
 }
 $g.Dispose(); $font.Dispose();$brush.Dispose()
 $bmp.Save((Join-Path $folder ($names[$id]+"-day.png")),[Drawing.Imaging.ImageFormat]::Png)
 $bmp.Dispose()
 if (@(Get-ChildItem $gallery -Filter *.png | Get-FileHash |Select-Object -ExpandProperty Hash -Unique).Count -ne 12) {throw 'Expected 12 distinct frames'}
}
