# J1900 部署与恢复

当前试运行使用 [单容器部署](../docs/phase17/README.md)，只需 single/docker-compose.yml 与复制为 .env 的 single/.env.example。以下为旧部署说明。

J1900 运行 Caddy、NestJS 与 PostgreSQL，已有 Registry:2 保持独立。Compose 工程不创建 Registry 服务、网络或卷。正式域名、证书、校内网段、磁盘空间、CPU 指令和已有代理需由部署人员在上线窗口确认。Windows 11 构建 **linux/amd64** 镜像。

## Windows 构建

在以待发布提交为 HEAD 的干净集成工作树中使用 PowerShell 7 和 Docker Desktop 的 Linux 容器。先预览计划或仅本机构建。获准访问目标仓库后再执行推送命令。

```powershell
.\docker\build-and-push-lan.ps1 -Registry 192.0.2.49:5000 -Plan
.\docker\build-and-push-lan.ps1 -Registry 192.0.2.49:5000 -NoPush
.\docker\build-and-push-lan.ps1 -Registry 192.0.2.49:5000
```

默认 `-Target All` 构建 Server 与 Caddy + Studio 两套镜像。单独构建用 `-Target Studio` 或 `-Target Server`。`-Plan` 仅显示参数，`-NoPush` 构建并加载到本地 Docker 引擎。Studio 由 `Dockerfile.studio-source` 在 Node 24 阶段按锁文件安装依赖、执行类型检查和生产构建，显式启用 `VITE_STUDIO_HISTORICAL_CORRECTIONS=1`。Phase 14 源码构建从仓库根目录按白名单复制课表、教学周与倒计时共用模型。服务端镜像包含通知和考勤模块及 001 至 006 迁移。部署时先确保服务端迁移完成，再启用新版 Studio 和教室端。班主任启用平台考勤前应先更新各台宿主并解锁升级教学包。旧程序只会记录本地考勤，启用后这些数据不会同步到平台。Studio 运行镜像只复制构建结果，工作树内的 dist、Mock 脚本和 .env 均不作为输入。

如需复用外部已验收的生产构建，可指定 `-StudioDist C:\path\to\studio\dist -StudioRevision <Studio完整提交SHA>`。此路径跳过源码构建，操作者须确认来源、历史更正开关和静态资源内容，避免混入演示或敏感文件。脚本检查入口和 JS 文件，但无法通过文件名验证其来源。

脚本默认用 Git 短 SHA 打标签，在 `.local/campus-images` 留存构建元数据及推送后的摘要。推送逐个执行，全部成功后才用同一次输出的 `pinned` 引用更新 `SERVER_IMAGE` 和 `STUDIO_IMAGE`。若 Registry 当前只开 HTTP，需先核实 Windows 构建端和 J1900 拉取端的信任配置，权限限制到构建机与本机拉取。可用 `-RegistryHttp` 对已确认的 HTTP Registry 选择单次 BuildKit 推送。脚本不更改 Docker daemon 配置，J1900 拉取仍使用本机信任策略。参阅 [Docker 镜像导出器](https://docs.docker.com/build/exporters/image-registry/)。参阅 [Docker Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/)。

## 首次启动

1. 在独立部署目录放置本目录文件，从 `.env.example` 生成 `.env` 并填写现场参数。填入 Server 和 Caddy+Studio 镜像摘要；Studio 交付前可用官方 Caddy 基础镜像验证 API。Caddy 从学校证书链和密钥文件提供 HTTPS，数据库不映射主机端口。
2. 以有权管理员准备独立 DBA 密码、应用数据库密码（至少 24 字符）和 TLS 文件。秘密目录只允许运维账户访问。Compose 文件型 secret 为绑定挂载，容器内 PostgreSQL 用户、Node 用户及 Caddy 必须能读各自文件；可用私有父目录配合文件只读权限，不复制到镜像或仓库。
3. 在独立部署目录运行下文的只读预检，通过后再启动数据库、运行不可变迁移、初始化一个学校。初始化只需执行一次。下面密码通过标准输入传给一次性容器；运维输入时关闭回显。

```sh
docker compose config --quiet
docker compose up -d --wait db
docker compose --profile tools run --rm --no-deps admin
printf 'Bootstrap password: ' >&2
stty -echo
IFS= read -r bootstrap_password
stty echo
printf '\n' >&2
printf '%s' "$bootstrap_password" | docker compose --profile tools run -T --rm --no-deps \
  -e CW_SCHOOL_NAME='校内显示名称' -e CW_BOOTSTRAP_USER=admin admin node dist/cli.js bootstrap
unset bootstrap_password
docker compose up -d --wait server caddy
```

生产域名必须能在校内解析；教室及教师终端的证书信任链应覆盖该域名。现有反向代理占用 443 时，可委派入口并让代理执行校园网限制。使用内部非冲突端口绑定 Caddy，并用代理到 Caddy 的受控网段设置允许列表。Caddy 默认校验直接对端 IP，复用上游入口时须由上游以真实客户端来源执行校内限制。默认 HTTPS 源为 CW_HOST 的标准端口。若终端直接访问非标准端口，用 CW_PUBLIC_ORIGIN 指定浏览器外部源。参阅 [Caddy 反代及 WebSocket](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)。

验收管理员登录、教师激活和两班权限；再走同班配对、发布、拉投影及应用回执，复核异班无变动。检查 `docker compose ps` 与 `docker compose logs --tail=100 server caddy db`。应用的 /health/live 和 /health/ready 仅供容器内部探针。正式日志和备份均按学校制度管理；备份不要通过普通群聊传输。

## 现场只读预检

获准部署后，在首次启动及每次升级前，从有权读取 secret 的本机账户运行。需要 Python 3.10+ 和 Docker Compose 插件。使用与实际启动相同的部署目录和环境变量，先排除遗留的环境变量覆盖。

```sh
cd /path/to/deploy
python3 -B preflight.py
```

脚本在脚本所在目录执行 `docker compose --profile tools config --format json`，仅在内存读取结果，不打印 Compose 原文、密码或路径。不拉取镜像、不启动容器、不访问数据库。检查两份应用镜像的 SHA-256 固定引用、迁移镜像、学校 ID、域名与 HTTPS 源、入口端口、内网限制、数据库网络、secret 文件及凭据分离，并在内存中验证 TLS 私钥配对、域名与有效期。成功返回 0，失败返回 1。数据库密码文件用 UTF-8 单行文本，末尾可带 LF。

只接受明确的私有网段、回环地址或 IPv6 ULA。默认按浏览器直连 Caddy 校验端口。若受控反向代理在 443 接入并转往内部非标准端口，使用 `python3 -B preflight.py --proxy-port 443`，并核对代理的来源限制。预检使用提供的证书作为临时信任锚，仍要在终端现场验证学校证书链、域名解析、浏览器与宿主信任、校外阻断、容器读取权限、镜像可拉取和机器负载。

开发机可运行 `python3 -B deploy/preflight_test.py -v`。测试另需 OpenSSL 命令行工具；只在临时目录复制 Compose 文件，生成虚构配置和短期测试证书，无需现场 .env。

## 备份、恢复和回退

- 在部署目录执行 `./backup.sh classwidget /path/to/backups`。由 PostgreSQL 容器的 pg_dump 生成一致性 custom archive，先校验归档目录再生成 SHA-256 文件。备份及摘要复制到另一台受控设备。数据卷和镜像仓库另有生命周期，保留所用镜像摘要及只读配置副本。定期用下一条命令演练实际恢复。参阅 [PostgreSQL 17 pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html)。
- `./restore-new.sh /absolute/backup.dump classwidget_restore_20261217` 先验摘要，再创建全新数据库并以单事务恢复。原库继续作为证据。用同版本镜像在隔离入口验证账号、排班、历史、设备授权及回执后，再在维护窗口设置 CW_DB_NAME 指向已验收的库并重启应用。设备和教师状态会回到备份时间点，逐项复核备份后撤销过的授权，再开放入口。
- 升级前保留旧 `.env` 与镜像摘要，核对卷和异机备份空间，将候选摘要写入 `.env`。运行 `./upgrade.sh classwidget`。脚本先拉取候选镜像，再停入口和应用、备份、迁移、检查服务和入口就绪。迁移失败保留停机状态和备份。PostgreSQL 主版本升级另立计划并演练，不随普通应用更新。
- 应用回退前检查目标镜像的迁移清单。如果库尚未产生新迁移，可以恢复旧镜像摘要。如果新迁移已提交，旧镜像会拒绝未知清单。按上一条恢复到新库，离线核对切换点及需要人工补录的更新，再切旧镜像。不要用旧二进制直接打开新版本数据或自动覆盖当前库。
- 管理设备密钥时先撤销旧绑定，再由原设备重新配对及核实回执。证书和数据库口令按现场维护窗口轮换，两边准备新密钥后再滚动重启。数据库应用口令应在 PostgreSQL 修改角色密码并更新挂载 secret，两项均确认后再启动服务。正式留存与轮换周期由学校确认。

排查顺序为域名及证书、Caddy 访问网段、数据库健康、迁移清单、服务就绪、设备在线与绑定代次。断网只显示窗口内缓存，整机停机期间教师和设备联网登记均不可用。恢复后先重新获取 authoritative 投影，把发布和应用回执分别核对。

## Windows 回环验收

安装服务端测试依赖后运行 `pwsh -File deploy/test-isolated.ps1`。脚本使用专用 Compose 项目、回环端口、虚构证书和真实 Studio 生产构建，验证 HTTPS、JS/CSS 资源、WSS、数据库初始化、备份及新库恢复。加 `-PushToLoopback` 在随机回环端口启动临时 Registry:2，验证推送摘要及归档 blobs，再用已加载镜像演练升级。正式 Registry 拉取策略由 J1900 的 Docker 配置验收。此模式要求构建输入已经提交。隔离项目退出时清除，证据写入该项目对应的 `.local/` 目录。
