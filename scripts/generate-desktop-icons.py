"""Deterministic ClassWidget mark. Pillow is only used to rasterize our geometry."""
from pathlib import Path
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parents[1] / 'desktop/assets/classwidget'
root.mkdir(parents=True, exist_ok=True)
# A single open C made from three aligned widget surfaces. No borrowed artwork.
svg = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
<rect x="8" y="8" width="240" height="240" rx="56" fill="#075BC8"/>
<rect x="54" y="54" width="148" height="42" rx="12" fill="white"/>
<rect x="54" y="108" width="58" height="94" rx="12" fill="white"/>
<rect x="124" y="160" width="78" height="42" rx="12" fill="white"/>
</svg>'''
(root / 'classwidget.svg').write_text(svg, encoding='utf-8')
scale = 4
im = Image.new('RGBA', (256*scale, 256*scale))
d = ImageDraw.Draw(im)
for box, radius, fill in [((8,8,248,248),56,'#075BC8'),((54,54,202,96),12,'white'),
                          ((54,108,112,202),12,'white'),((124,160,202,202),12,'white')]:
    d.rounded_rectangle(tuple(x*scale for x in box), radius=radius*scale, fill=fill)
for size in [16,20,24,32,40,48,64,128,256]:
    im.resize((size,size), Image.Resampling.LANCZOS).save(root / f'classwidget-{size}.png')
im.resize((256,256), Image.Resampling.LANCZOS).save(root/'classwidget.ico', sizes=[(n,n) for n in [16,20,24,32,40,48,64,128,256]])
