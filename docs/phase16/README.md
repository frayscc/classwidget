# Phase 16 · Docker Hub 与单文件部署

登录 [Studio](https://classwidget.example.org) 时，学校 ID 填首次建校时 `.env` 中的 `CW_SCHOOL_ID`（默认 `classwidget-pilot`），账号填 `admin`，使用安装时设置的密码。J1900 旧实例已打开登录页。用户确认此前 502 源自 NPM 主机名内的制表符。保留原入口，主机名只填 `cw-pilot-studio`，端口单填 `8080`，协议 HTTP，启用 WebSockets 和 HTTPS 证书、Force SSL。不要粘贴制表符或前后空格。

## 清空原试运行并重新建校

使用 [原试运行清理脚本](../../deploy/cleanup-pilot-ab16e282ab1a.sh) 前，确认不再需要原学校、管理员、数据和备份。将脚本放在 J1900 的 `/root/` 下，以原 root 账号运行 `cd /root && bash cleanup-pilot-ab16e282ab1a.sh`。请记下终端打印的 `CW_NPM_NETWORK` 供下次安装使用。脚本不会询问第二次。

脚本只针对 `/root/docker/classwidget` 中的 `cw-pilot-ab16e282ab1a`，核验项目标记、原始 Compose 摘要、卷归属和目录文件清单。永久删除该项目容器、私有网络、命名卷、安装文件、密钥及本目录内的原试运行备份，保留 NPM、共享网络、Registry、镜像及其他站点。清理期间该域名可能显示 502。未授权访问 J1900 终端，现场由用户执行。

## 新学校的 .env

清空后在 `~/docker/classwidget` 放置新版 [docker-compose.yml](../../deploy/hub/docker-compose.yml)，把 [.env.example](../../deploy/hub/.env.example) 另存为同目录的 `.env`。可参考下面的配置。

```dotenv
CW_SCHOOL_ID=school01
CW_NPM_NETWORK=npm_default
```

将网络名改成清理时打印的实际值。学校 ID 长度 1 至 128，首字符为英文字母、数字或下划线，后续也允许点、短横线和波浪线。区分大小写。未设置或留空时使用 `classwidget-pilot`。首次初始化和日后启动均读取同一配置，若当前终端已导出同名变量，先取消导出。改 ID 不会重命名既有数据库中的学校。清空后直接执行下方“仅适用于全新空白实例”，跳过迁移步骤。

## 部署约定

- 使用 [docker-compose.yml](../../deploy/hub/docker-compose.yml)。在 J1900 以同一用户维护 `~/docker/classwidget/docker-compose.yml` 、`.env` 和 `~/docker/classwidget/data/`。PostgreSQL 数据在 `./data/postgres`，数据库密钥在 `./data/keys`，Caddy 的临时内容随容器释放。没有命名卷和主机端口映射。
- 使用支持 [configs.content](https://docs.docker.com/reference/compose-file/configs/) 的 Docker Compose 2.23.1 或更新版本。运行 `docker inspect npm --format '{{range $n, $_ := .NetworkSettings.Networks}}{{println $n}}{{end}}'` 查看可用网络，在 `.env` 中设置 `CW_NPM_NETWORK`。只把 Studio 接入 NPM 网络。代理容器名为 `npm`，启动时解析其 IPv4。若 NPM 重建后地址变化，在部署目录执行 `docker compose restart cw-pilot-studio`。
- 沿用校园网隔离方式。投入真实使用前在校内核对证书、登录、教室配对及回执，并从校外验证不可访问。不要把密码、令牌、备份或 data 目录上传到 GitHub。
- [构建分支](https://github.com/frayscc/classwidget/tree/codex/pilot-20261221-1)是独立源码快照，不与 main 合并。[Actions 运行](https://github.com/frayscc/classwidget/actions/runs/50790750762) 只使用仓库 Secret `DOCKERHUB_TOKEN` 登录，目标为 `frayscc/classwidget-server:pilot-20261221.1` 和 `frayscc/classwidget-studio:pilot-20261221.1`。不写 latest。确认两个标签均能拉取后才可切换。原本地 Registry 仅供回退。

## 从 J1900 的旧实例切换

当前能登录就无需先拆除。以下步骤只供管理员选择维护时间后执行。适用于用户贴出的项目 `cw-pilot-ab16e282ab1a`、普通 Linux Docker、本地 PostgreSQL 17.12 存储卷。请先留存独立备份。不要用 `down -v`。切换前禁止其他人继续录入。

1. 将上面的单份 YAML 保存为 J1900 的 `~/docker/classwidget-next/docker-compose.yml`，核对 NPM 网络名。先在此新目录运行 `docker compose config --quiet && docker compose pull`，确认工作正常。不要在旧目录并排放置 compose.yaml 和 docker-compose.yml。
2. 下列命令在原实例仍运行时执行。先停应用并备份，再删除旧容器，保留旧目录、数据卷和镜像。使用已停止的数据库卷只读复制。保留数据的迁移必须沿用 `CW_SCHOOL_ID=classwidget-pilot`。若旧容器已经删掉，先从原目录按[旧方案](legacy-pilot.md)用 `docker compose -f compose.yaml up -d` 恢复原实例并核对，不要重新初始化。

```bash
(
  set -eu
  umask 077
  cd "$HOME/docker"
  project=cw-pilot-ab16e282ab1a
  volume=${project}_database
  test "$(cat classwidget/.pilot-project)" = "$project"
  test "$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$volume")" = "$project"
  test -f classwidget-next/docker-compose.yml
  test ! -e classwidget-next/data
  test ! -e classwidget-original
  test ! -L classwidget-original
  test ! -L classwidget-next
  test ! -L classwidget
  (cd classwidget-next && docker compose config --quiet && docker compose pull)
  (
    cd classwidget
    docker compose -p "$project" -f compose.yaml stop cw-pilot-studio server
    bash backup.sh classwidget_pilot
    docker compose -p "$project" -f compose.yaml down --timeout 90
  )
  test -z "$(docker ps -q --filter "volume=$volume")"
  mkdir -m 700 classwidget-next/data
  mkdir classwidget-next/data/postgres classwidget-next/data/keys
  cp classwidget/secrets/db-{admin,app}-password classwidget-next/data/keys/
  chmod 444 classwidget-next/data/keys/db-*-password
  chmod 755 classwidget-next/data/keys
  docker run --rm --network none --pull never \
    --mount "type=volume,src=$volume,dst=/old,readonly" \
    --mount "type=bind,src=$PWD/classwidget-next/data/postgres,dst=/var/lib/postgresql/data" \
    --entrypoint sh postgres:17.12-bookworm -ec '
      test "$(cat /old/PG_VERSION)" = 17
      test ! -e /old/postmaster.pid
      test -z "$(ls -A "$PGDATA")"
      cp -a /old/. "$PGDATA/"
      test -s "$PGDATA/global/pg_control"'
  mv -T classwidget classwidget-original
  mv -T classwidget-next classwidget
  cd classwidget
  docker compose up -d --wait
  docker compose ps
)
```

3. 在 Studio 用原管理员登录，核对班级及应用回执。迁移不会重设账号。新旧项目共用 NPM 主机名，不要同时运行。若切换前中断，在原目录恢复旧项目。切换后若新库尚无新增数据，可先在新目录执行 `docker compose down`，再进 `~/docker/classwidget-original` 执行 `docker compose -f compose.yaml up -d`。若已录入数据，先停止写入并备份，分别核对后再决定回退。保留原目录和卷。
4. 日常使用 `cd ~/docker/classwidget` 后执行 `docker compose ps`、`docker compose logs --tail 50` 或 `docker compose up -d`。备份用 `(umask 077; docker compose exec -T db pg_dump -U campus_dba -d classwidget_pilot -Fc > "$HOME/classwidget-$(date +%Y%m%d-%H%M%S).dump")`，另行妥善保管。不要在线复制正在写入的 PostgreSQL 数据目录。

## 仅适用于全新空白实例

旧实例切换时跳过本节。全新目录只放上述 YAML 和 `.env`，先核对学校 ID。确认没有旧项目运行、没有同名 Compose 项目，使用 Bash 执行一次以下初始化。数据库用户与管理员分开。

```bash
(
  set -eu
  cd "$HOME/docker/classwidget"
  umask 077
  test ! -e data
  test -f .env
  unset CW_SCHOOL_ID CW_NPM_NETWORK
  docker compose config --quiet
  docker compose pull
  mkdir -m 700 data
  mkdir -m 755 data/keys
  for role in admin app; do
    openssl rand -hex 32 > "data/keys/db-$role-password"
    chmod 444 "data/keys/db-$role-password"
  done
  docker compose up -d --wait db
  read -rsp '管理员密码（12 至 128 位） ' pw </dev/tty
  echo
  read -rsp '再次输入 ' check </dev/tty
  echo
  test "$pw" = "$check"
  printf '%s' "$pw" | docker compose run -T --rm --no-deps \
    -e CW_SCHOOL_NAME='ClassWidget 试运行学校' -e CW_BOOTSTRAP_USER=admin \
    server sh -ec 'node dist/cli.js migrate && node dist/cli.js bootstrap'
  unset pw check
  docker compose up -d --wait
)
```

## 复测范围

已从 Docker Hub 按摘要拉回两份 linux/amd64 镜像。本机 Windows Docker Desktop 的独立项目已通过空库迁移、管理员初始化、模拟代理访问、静态文件、登录、/me、WebSocket 订阅。删除三容器再从同一 ./data 重建，原管理员仍可登录。原卷到目录的现场切换、实际 NPM 代理和外网隔离仍须在 J1900 验证。
