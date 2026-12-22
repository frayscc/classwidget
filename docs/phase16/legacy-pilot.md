# 原局域网 Registry 部署存档

只用于核对原实例和回退。新部署见 [Phase 16 当前手册](README.md)。

## 在 J1900 上首次安装

部署目录固定为 `~/docker/classwidget`，请用日后维护服务的 Linux 用户执行。前端、后端和 PostgreSQL 由同一个 Docker Compose 项目管理。首次安装由 `install.sh` 生成 `.env` 和 `secrets/`，通过 `compose.yaml` 启动数据库、迁移、初始化管理员，再启动后端和 Studio。首次安装完成后直接使用 `docker compose` 管理。备份在目录内的 `backups/`，PostgreSQL 实时数据仍在独立的 Docker 命名卷中，单独复制部署目录不能代替数据库备份。

以下命令用于新安装。若已按上一版命令完成或开始初始化，请保留原目录并使用原项目，避免重复建库。

使用可运行本机 Docker 和 Compose 的 Bash 终端。Compose 需要支持 `up --wait --wait-timeout`。准备好已运行的 NPM 容器全名，以及它所在的自定义 bridge 网络名。选择 NPM 和 Studio 共用的网络，避免同一对容器共用多个网络。先确认该域名未被其他站点使用。

```bash
(
  set -eu
  umask 077
  export CW_REGISTRY=127.0.0.1:5000
  img="$CW_REGISTRY/classwidget-pilot@sha256:f83036d9fe1ff15d22d77f54bf97db40db4ed25eaca9b7e7c59f61f7cc30c47d"
  dir="$HOME/docker/classwidget"
  if [[ -e "$dir" || -L "$dir" || -e "$HOME/classwidget-pilot-8b591df710ab/.pilot-project" ]]; then
    echo '已有部署目录或旧试运行项目，停止首次安装。' >&2
    exit 1
  fi
  docker compose version
  docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Networks}}'
  read -rp 'NPM 容器全名 > ' npm </dev/tty
  read -rp 'NPM 网络名 > ' net </dev/tty
  docker pull "$img"
  mkdir -p "$HOME/docker"
  mkdir -m 700 "$dir"
  cid=$(docker create --network none "$img")
  trap 'docker rm "$cid" >/dev/null' EXIT
  docker cp "$cid:/pilot/." "$dir/"
  cd "$dir"
  bash install.sh "$npm" "$net"
)
```

脚本默认从本机 127.0.0.1:5000 拉取三个固定摘要。若首个拉取失败且 Registry 仅监听 LAN 地址，可在 Docker 已允许该 Registry 的前提下把上方地址改为 192.0.2.49:5000。不会修改 Docker 配置或重启服务。回环地址的行为见 [Docker daemon 文档](https://docs.docker.com/reference/cli/dockerd/#insecure-registries)。PostgreSQL 单独使用本机已有的 `postgres:17.12-bookworm`，不存在时直接拉取官方镜像。

请输入两次 12 至 128 位管理员密码，终端不回显。唯一账号为 `admin`，学校名为「ClassWidget 试运行学校」，时区 Asia/Shanghai，初始班级和学生均为零。不要上传密码、Cookie、设备码、数据库文件、.env 或 secrets 目录。安装脚本检查 CPU 执行、镜像架构、容器加入的网络和项目资源冲突，使用随机独立项目、数据库卷和凭据。记录安装目录及首次备份位置。不要移动或删除它们。

## NPM 入口

按 [NPM 共享 Docker 网络说明](https://nginxproxymanager.com/advanced-config/#best-practice-use-a-docker-network)新增 Proxy Host。仅 Studio 加入所选网络，三个服务均不向主机映射端口。

| 设置 | 填写 |
|---|---|
| Domain Names | classwidget.example.org |
| Scheme / Forward Hostname / Port | http / cw-pilot-studio / 8080 |
| Websockets Support | 开启，保留原路径和查询参数 |
| SSL | 选择覆盖该域名且终端信任的证书，开启 Force SSL |
| 客户端网段 | 不新增 IP 白名单。依赖现有校网边界，禁止新增公网转发 |

保留默认 Host、X-Real-IP、X-Forwarded-Proto 转发，见 [NPM 默认代理配置](https://github.com/NginxProxyManager/nginx-proxy-manager/blob/develop/docker/rootfs/etc/nginx/conf.d/include/proxy.conf)。Caddy 只接受指定代理容器的 IPv4、对应域名和 HTTPS 转发标记。此检查只识别内部代理，不区分校内和校外用户。检查 NPM 所在网络不会被无关容器占用代理名或地址。若 NPM 地址变化，执行下方 refresh。不能把仅靠内网 DNS 解析当作访问隔离验收。

## 现场验收

1. 查看安装末尾的容器状态和空学校核对结果。db、server 必须 healthy，cw-pilot-studio 应持续运行，无主机端口映射。容器镜像声明的 443/tcp 等不等于已映射。
2. 校内 DNS 应到达 NPM。构建机一度解析为 192.0.2.2，需现场确认其转发关系。校内浏览器应能通过证书校验，断开 Wi-Fi 和校内 VPN 后用蜂窝网络检查无法打开。若校外可访问，禁用本次新建的站点，先排查网络边界，不要录入数据。
3. 在 Windows 集成工作树运行 `node deploy/pilot-check.mjs --origin https://classwidget.example.org`。默认只读首页和静态资源。可另加 `--auth-boundary` 核对未登录的 API 与 WSS 拒绝，可能生成审计记录。登录 admin，核对空白学校。班级由用户自行建立。
4. 后续由用户指定试运行班，验证班主任授权、Studio 发布、Windows 配对和回执、断网缓存、撤权清理。记录 J1900 负载和延迟。真实学生数据、批量写入、正式割接、跨版本恢复均未获本轮授权。

## 续装、备份与暂停

始终使用同一用户，进入 `cd "$HOME/docker/classwidget"`。在此目录操作前确认无外部 COMPOSE_* 或 CW_* 覆盖。首次提取命令会拒绝已有目录。按实际容器和网络名替换以下占位符，每次只执行所需命令。

```bash
# 初次参数或拉取失败，尚未生成 .env 和 secrets 时
CW_REGISTRY=127.0.0.1:5000 bash install.sh '容器名' '网络名'
# 仅限初始化中断且 .env、.pilot-project 和 secrets 已存在时
bash install.sh '容器名' '网络名' resume
# 仅限安装完成后 NPM 同名容器 IP 改变，重新读取并只重建 Studio
bash install.sh '容器名' '网络名' refresh
# 查看与备份
docker compose ps
docker compose logs --tail 50
bash backup.sh classwidget_pilot
```

备份在 backups 下生成 .dump 和 .sha256，需另行妥善保管。安装时已自动做一次空库备份。若要暂停，先在 NPM 禁用本次新增的 Proxy Host，再在本目录运行 `docker compose stop` 保留卷。恢复时运行 `docker compose start` 并核对服务后启用同一入口。不要删除卷或在原库上试验恢复。

## 构建与验证记录

应用源码 `8b591df710ab723775ebe83183302092eb88a3ad`，Linux amd64。Registry 为 192.0.2.49:5000。每个新标签推送前均检查原标签不存在，推送后对照清单摘要及配置、层的大小。脚本包由 `docker/build-pilot-kit.ps1` 离线构建，scratch 单层，仅包含 install.sh、compose.yaml、Caddyfile、init-db.sh、backup.sh。经临时未启动容器提取，五份文件逐一校验 SHA256。构建脚本本身不会推送。

| 仓库与标签 | SHA256 清单摘要 |
|---|---|
| classwidget-server:pilot-8b591df710ab | 5c917f342cea3376248eb8396120e712d96a473aaad0a8aa97373c5938e37d39 |
| classwidget-studio:pilot-8b591df710ab | de1ad3f1164bda8d67c0758657cad0ab7589e356425e991589d2e9c5f1973955 |
| classwidget-pilot:kit-f8fa01fcad99f699 | f83036d9fe1ff15d22d77f54bf97db40db4ed25eaca9b7e7c59f61f7cc30c47d |

- `pwsh -NoProfile -File deploy/test-npm-pilot.ps1` 在 Windows Docker Desktop 本机使用已有镜像、模拟代理和临时内网，验证空库迁移、初始化、前端资源、登录、/me、WebSocket 订阅、错误域名及协议、非代理访问拒绝和备份可读性。需要与本次相同的本地 127.0.0.1:50123 应用标签、node:24-bookworm-slim、PostgreSQL 17.12 和 server 依赖。
- 另外用 Git Bash 临时副本适配本地 Docker Desktop 管道和测试输入，运行安装、中断续装、重复安装拒绝和代理刷新。未在 Linux 真机执行交互式密码输入。
- `node --test deploy/pilot-check.test.mjs` 回环测试 6 项通过。现场 NPM、校外隔离、真实设备和 J1900 的兼容性仍待验证。
