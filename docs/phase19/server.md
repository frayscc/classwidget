# 离线语音服务端维护

## 上线前核对

- 本次只更新单容器 SQLite 平台。旧 PostgreSQL 路径不提供语音接口。学校、账号、配对、通知、课表等原有接口仍可独立使用。
- SQLite 结构从 2 升至 3，增加个人音色、偏好、设备授权三张表。首次升级前自动生成 `data/backups/preupgrade-*.db`，另请在维护窗口备份数据目录。若要回到不识别新结构的旧版，先停止新实例，保留新数据副本，再按原恢复流程恢复升级前的库。回退会失去升级后的写入。
- 配置与反向代理入口沿用现状。部署前检查 NPM 允许约 7 MiB 的 JSON 请求体，建议上限 8 MiB，保留 Range、If-Range、Cookie、Origin、X-CSRF-Token、Authorization 请求头。不要缓存语音接口。现有镜像标签和生产 Compose 均未改动。
- 单容器镜像包含 FFmpeg 和两条授权中文参考音频，默认女声。模型需由管理员按许可另行导入，客户端首次启用时按需下载。学校服务器仅存储、转码及下载文件，不接收桌面提交的合成文本，也不执行模型推理。

## 准备与发布模型

在能下载上游文件的构建机，先阅读 [模型来源与实测建议](engine.md)、[模型准备脚本](../../tools/zipvoice/prepare.py) 和模型、声码器、词典的授权。确认具备相应使用权且满足非商业用途限制后，再运行以下命令。Python 仅用于准备文件，教室电脑无需安装。

```powershell
python tools/zipvoice/prepare.py --root .local/zipvoice --model both --accept-cc-by-nc
```

将生成的 `zipvoice` 和 `zipvoice-distill` 两个目录复制到部署目录下的 `./data/import/`，使容器内的 node 用户可读取。每个目录只放准备工具生成的七个文件。管理员须核对传输前后的文件摘要。下面的命令仅供授权上线时执行。工作目录为现有 Compose 项目。

```sh
docker compose exec -T --user node classwidget node dist/tts-import.js model zipvoice 1.0.0 "ZipVoice" /app/data/import/zipvoice
docker compose exec -T --user node classwidget node dist/tts-import.js model zipvoice-distill 1.0.0 "ZipVoice Distill" /app/data/import/zipvoice-distill --default
```

- `--default` 将该模型放到清单首位。新模型首次上线可只装其一。更新某型号时使用新版本号重新导入，旧版本正在使用的同一版本号不能指向不同内容。下架用 `node dist/tts-import.js remove-model zipvoice`，当前清单会立即去掉这项。回退可重新导入留存的旧目录和原版本号。
- 目录只允许不超过 1 GiB 的普通文件，包含 encoder.onnx、decoder.onnx、vocoder.onnx、tokens.txt、lexicon.txt、lexicon-en-us.txt 和 variant.txt。最后一项必须与模型 ID 一致。文件经 SHA256 归档在 `data/tts/blobs/`，相同内容共享。最后一步原子替换 `data/tts/catalog.json`，读取新清单无需重启。失败时保持上一份清单。
- 管理员确认导入完成后可移走导入目录，勿将资产目录设为公开静态路径。下架只更新可见范围，旧文件不会被自动删除。清理前先备份，避免误删其他版本复用的文件。遇到 import.lock 时先核对是否有正在执行的导入任务，仅在确认上次导入已异常退出后处理残留锁。
- 非容器开发环境设置 `CW_DATA_DIR`，确保 PATH 中有 FFmpeg。编译服务端后，在仓库根执行 `node server/dist/tts-import.js presets tools/zipvoice/presets/presets.json`。容器已内置同一清单，覆盖预设时再运行 `docker compose exec -T --user node classwidget node dist/tts-import.js presets /app/data/import/presets.json`。按 JSON 数组顺序展示，首项默认。清单每项必须含 id、name、wav、transcript、source、license 和 authorized，获授权后方可将 authorized 设为 true。每次导入替换所有预设，已覆盖的清单优先于镜像内置清单。不要把研究演示人物的录音直接作为发布素材。

## 账号和教室

Studio 中，教师仅能管理自己的参考录音与音色。班主任和共同班主任可明确授权指定绑定设备使用自己当前与后续的个人音色。一台设备只保留一位授权教师。新授权覆盖原授权，撤销只能作用于自己的授权。角色发生变化后原授权失效，恢复任职需要重新授权。旧设备凭证失效后不能再下载，重新配对不会继承原授权。

录音建议约 3 秒、清晰、单人、无背景音乐。支持 WAV、MP3、M4A、AAC、FLAC、OGG、WebM。每份最多 5 MiB，解码后限 1 至 12 秒。转码并检查静音，统一为 24 kHz、16 位单声道 WAV。每位教师最多 12 个音色，名称限 32 字符，原文限 200 字符。名称与原文中的换行和制表符按空格处理，拒绝其他控制字符。服务器不识别说话人身份或校正录音原文，录音授权须由上传者确认。原始上传转码后不保留。个人音色与原文存入 SQLite，进入现有每日备份。请像保护数据库一样保护所有备份，清除单条音色不会追溯修改历史备份。系统预设与模型存放在镜像或资产目录，单独备份。

授权撤销、更新或删除后，新请求会检查当前权限和版本。已下载至离线设备的内容须在设备下次联网同步时清理。需要即时撤销时，请让对应教室联网并核实本机状态。

## 接口约定

下面是当前单容器的扩展路由。基础契约和内存 Mock 保持原状。浏览器沿用 cw_session，写操作还需要同源 Origin 和 X-CSRF-Token。设备路由只接受当前绑定的 Bearer 凭证。所有文件链接使用同源绝对路径。

| 路由 | 作用 |
| --- | --- |
| GET /api/v1/tts | 预设、本人的个人音色、选项、可管理的设备与授权状态 |
| GET /api/v1/device/tts | 模型、预设、当前可用个人音色和选中 ID |
| POST /api/v1/tts/voices | 传 name、transcript、consent 和无前缀的标准 audioBase64 |
| PUT 或 DELETE /api/v1/tts/voices/{id} | 修改时同创建，audioBase64 可省略。删除无需请求体 |
| PUT /api/v1/tts/selection | 传 voiceId |
| PUT /api/v1/tts/devices/{bindingId} | 传布尔值 authorized |
| GET 或 HEAD 清单返回的 url | 模型与音频均支持字节范围、ETag 和 If-Range，合法范围返回 206，不可满足时返回 416 |

校验与权限检查在音频转换之前及写入前分别执行。写操作成功后直接返回完整列表。个人录音文件地址包含音色版本，修改后旧链接失效。文件在 SQLite 事务结束后发送。查不到清单时先核对操作员身份、模型导入结果和当前设备绑定，遇到请求体过大先检查反向代理上限。

## 本地验收

```powershell
npm.cmd --prefix server run build
npm.cmd --prefix server test
docker --context desktop-linux buildx build --load --platform linux/amd64 -f deploy/single/Dockerfile -t cw-local:offline-tts-19 .
pwsh -File deploy/test-single.ps1 -Image cw-local:offline-tts-19 -Tts
pwsh -File deploy/test-single.ps1 -Image cw-local:offline-tts-19 -Tts -UpgradeFrom18
```

服务端测试使用临时目录和虚构账号。需要与桌面联调时，在本机先设 `CW_DATA_DIR` 指向工作树内的 `.local/19-e2e/data`，按上文导入预设和两套模型，再运行 `node server/test/tts-e2e.mjs`。它仅监听 127.0.0.1 的 4189 端口，在临时目录写入设备绑定。请勿发布或提交该目录。创建 `.local/19-e2e/stop` 空文件停止联调进程，再次启动前移走该标记。
