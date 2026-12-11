from PIL import Image,ImageDraw,ImageFont
from pathlib import Path
root=Path(__file__).resolve().parents[1]
folder=root/'docs/phase04.1/screenshots'
font_path='C:/Windows/Fonts/msyh.ttc'
for theme in ['light','dark']:
 for direction in ['neutral','colorful']:
  bg='#ECEEF3' if theme=='light' else '#101115';ink='#17181D' if theme=='light' else '#FFFFFF'
  board=Image.new('RGB',(1920,1080),bg);draw=ImageDraw.Draw(board)
  f=lambda n:ImageFont.truetype(font_path,n)
  draw.text((80,40),'ClassWidget · Apple '+direction.title(),font=f(36),fill=ink)
  draw.text((80,96),'1920×1080 · 100% DPI · 原生离屏布局预览，非桌面实拍',font=f(22),fill=ink)
  for x,name,label,cells in [(192,'calendar','School Calendar','6x4'),(748,'countdown','Countdown','6x4'),(1304,'schedule','Schedule','6x8')]:
   material='colorful' if direction=='colorful' and name=='countdown' else 'neutral'
   im=Image.open(folder/f'{name}-{theme}-{material}-{cells}.png').convert('RGBA')
   draw.text((x,150),label,font=f(24),fill=ink);board.paste(im,(x,196),im)
  draw.text((192,600),'核心 36–80 DIP',font=f(30),fill=ink)
  draw.text((192,648),'辅助至少 20 DIP · 不够空间就减信息',font=f(22),fill=ink)
  draw.text((192,690),'Calendar 红 · Countdown 靛蓝 · Schedule 蓝',font=f(22),fill=ink)
  draw.text((192,740),'默认选 Apple Neutral；可按组件选淡彩或完整彩色材质。',font=f(22),fill=ink)
  draw.text((80,1014),'示例事件 / 模拟课表 · 实际教室后排观看效果需人工验收',font=f(22),fill=ink)
  board.save(folder/f'1920-{theme}-{direction}.png')
# Comparable material strip, original native pixels at scale1.
for theme in ['light','dark']:
 board=Image.new('RGB',(1500,740),'#ECEEF3' if theme=='light' else '#101115');d=ImageDraw.Draw(board);ink='#17181D' if theme=='light' else '#FFFFFF';f=ImageFont.truetype(font_path,22)
 d.text((40,20),'Colorful / Tinted · 原生离屏材质局部对照',font=f,fill=ink)
 for i,name in enumerate(['calendar','countdown','schedule']):
  for j,material in enumerate(['colorful','tinted']):
   im=Image.open(folder/f'{name}-{theme}-{material}-6x4.png').convert('RGBA') if material=='tinted' or name!='schedule' else Image.open(folder/f'{name}-{theme}-{material}-6x8.png').convert('RGBA')
   if im.height>280:im=im.crop((0,0,424,280))
   board.paste(im,(40+i*480,80+j*320),im)
 board.save(folder/f'materials-{theme}.png')
