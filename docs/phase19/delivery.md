# 校内试用包 0.8.0

仅用于已授权的非商业环境。文件均在本机生成。请勿直接替换教学中的实例或将整份工作树推送到公开仓库。学校服务器没有被修改。

## 文件

| 本机交付目录中的文件 | 用途 |
|---|---|
| `classwidget-0.8.0-linux-amd64.tar` | 通过 Docker save 导出的本机测试镜像，包含 Studio、服务端、FFmpeg 和两个合成预设 |
| `zipvoice-distill-1.0.0.tar` | 推荐的双语 INT8 模型，含七个必要文件、SHA256 清单和使用声明 |
| `zipvoice-1.0.0.tar` | 可选的原版 FP32 模型，速度明显较慢 |
| `SHA256SUMS` | 以上归档的校验值 |

部署前阅读[服务端手册](server.md)，准备独立备份并确认可恢复。SQLite 将由结构版本 2 升到 3。配置与音色数据在原有的 `./data` 下。模型可单独更新，课堂终端按需获取。升级前需留出原库备份和模型文件空间。使用 Distill 的导入临时目录和正式文件合计约 367 MiB，另计镜像和归档。移动文件后先校验 SHA256。

## 在独立测试环境演练

以下命令仅供后续授权操作。将三份归档和校验清单放在同一目录。若只选择 Distill，也可用 `sha256sum` 分别比对镜像与 Distill 归档。Docker 在目标机器本地加载镜像，使用导出的本地名称，无需从仓库拉取。

```sh
sha256sum -c SHA256SUMS
docker load -i classwidget-0.8.0-linux-amd64.tar
```

在独立的 Compose 工程中使用原单容器模板，镜像改为 `cw-local:offline-tts-19-review`。不要和现有服务共用数据目录、代理域名或容器网络别名。学校实例的旧镜像、环境文件、SQLite 和密钥的备份应独立保管。待测试容器健康后，从该 Compose 工程根目录导入。将下方路径换成归档所在的绝对路径。仅在新建空目录解包，避免覆盖已有导入文件。

```sh
set -eu
kit=/path/to/verified-archives
mkdir -p ./data/import
mkdir ./data/import/tts-1.0.0
(
  cd ./data/import/tts-1.0.0
  tar xf "$kit/zipvoice-distill-1.0.0.tar"
  sha256sum -c zipvoice-distill-SHA256SUMS
)
docker compose exec -T --user node classwidget node dist/tts-import.js model zipvoice-distill 1.0.0 "ZipVoice Distill" /app/data/import/tts-1.0.0/zipvoice-distill --default
```

如需原版，用相同方法在空目录解包 `zipvoice-1.0.0.tar`，核对 `zipvoice-SHA256SUMS` 后，导入型号 `zipvoice` 并省略 `--default`。保留模型许可与来源说明。不要将试运行的设备凭据、教师录音或 SQLite 文件放入分发包。

## 验收和回退

先用测试账号检查上传、试听和设备授权，再用完整 Windows 便携包或安装版配对，下载模型并在断网重启后试听。测试普通通知、重要通知、确认回执、撤回后停止、设备解绑和重新配对。请在课堂中实际使用的音量、投影分辨率和 PPT/视频同时播放时验收。遇到问题先关闭自动播报，必要时关闭总开关。若要撤销服务器升级，请按照[恢复说明](server.md)恢复旧应用和升级前数据库，切勿让旧版直接写新结构。
