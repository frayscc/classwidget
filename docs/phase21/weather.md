# 天气组件

在桌面管理的「桌面壁纸 → 所在城市」开启联网并填写中国城市名称，保存后添加「天气」。即使保留 Windows 壁纸也可使用。无需绑定教室。4×2 默认显示当前气温、天气、当日低温与高温，4×4 及以上按空间增加预报。温度单位为摄氏度。2×2 等小尺寸优先显示气温。

桌面宿主仅在启用联网城市时使用 [Open-Meteo 地名检索](https://open-meteo.com/en/docs/geocoding-api)，不调用 Windows 定位。搜索文本发送给地名检索服务。仅添加天气卡片后，宿主使用选中城市的经纬度（保留两位小数）请求 [Open-Meteo 预报](https://open-meteo.com/en/docs)。两项服务均为外部 HTTPS 请求，学校或学生信息、设备配对凭据不参与。编辑城市后检查匹配到的省市，同名地点可能选中不同城市。

同一台电脑的多个实例共用缓存。正常每小时刷新，失败约 15 分钟后重试。上一次成功的报告在刷新失败或超过 70 分钟后标为缓存，满 24 小时失效。跨日不显示昨日的日温差。禁用联网城市后不再发起请求，天气卡片停止显示此前城市。切换城市时丢弃旧请求的返回结果。缓存文件位于本机设置目录下的 `wallpaper-weather.json`。经纬度只在宿主使用，预报投影不会写回实例设置。

## 数据与署名

天气数据来自 [Open-Meteo](https://open-meteo.com/)，地名数据源为 [GeoNames](https://www.geonames.org/)。按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 署名，气温经四舍五入，天气代码转换为中文和自绘图标。面向非商业教学的使用应遵循 [服务条款与请求限额](https://open-meteo.com/en/terms)。Vega 的天气组件仅供观察信息层次，未引入其网络代码、图标或素材。

## 验证

构建教学包后运行 `node --experimental-strip-types --test tests/weather.test.ts`。宿主单元测试默认不联网。手工测试 `paper::weather::tests::live_weather` 使用虚构场景下的「杭州」查询，不读取设备配置。
