#!/usr/bin/env bash
set +x
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "$0")"
die() { printf '停止：%s\n' "$*" >&2; exit 1; }
[[ $# == 2 || $# == 3 ]] || die '用法：bash install.sh NPM容器名 NPM网络名 [resume|refresh]'
npm=$1 network=$2 mode=${3:-install}
for name in "$npm" "$network"; do
  [[ $name =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || die '容器或网络名不合法'
done
[[ $network != bridge && $network != host && $network != none ]] || die '请选择 NPM 的自定义 bridge 网络'
unset COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE \
  SERVER_IMAGE STUDIO_IMAGE POSTGRES_IMAGE CW_HOST CW_NPM_NETWORK CW_NPM_IP CW_DB_NAME CW_SCHOOL_ID
endpoint=${DOCKER_HOST:-}
if [[ -z $endpoint || -n ${DOCKER_CONTEXT:-} ]]; then
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
fi
[[ $endpoint == unix:///* ]] || die '请在 J1900 本机使用本地 Docker'
[[ $(docker info --format '{{.OSType}}/{{.Architecture}}') =~ ^linux/(x86_64|amd64)$ ]] || die '需要 Linux x86_64'
docker compose version
help=$(docker compose up --help)
[[ $help == *--wait-timeout* ]] || die '需要支持 --wait-timeout 的 Docker Compose'
[[ $(docker network inspect -f '{{.Driver}}' "$network") == bridge ]] || die 'NPM 网络必须是 bridge'
[[ $(docker container inspect -f '{{.Name}} {{.State.Running}}' "$npm") == "/$npm true" ]] || die '请填写正在运行的 NPM 容器全名'
ip=$(docker container inspect -f "{{with index .NetworkSettings.Networks \"$network\"}}{{.IPAddress}}{{end}}" "$npm")
[[ $ip =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || die '该容器未接入所选网络或没有 IPv4'
printf 'NPM %s @ %s (%s)\n' "$npm" "$network" "$ip"

random_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
compose() { docker compose -p "$project" --env-file .env -f compose.yaml "$@"; }
case $mode in
  install)
    [[ ! -e .env && ! -e secrets && ! -e .pilot-project ]] || die '此目录已有配置，禁止覆盖'
    registry=${CW_REGISTRY:-127.0.0.1:5000}
    [[ $registry == 127.0.0.1:5000 || $registry == 192.0.2.49:5000 ]] || die 'Registry 地址不匹配'
    project=cw-pilot-$(random_hex 6)
    ;;
  resume|refresh)
    [[ -f .env && -f .pilot-project && -s secrets/db-admin-password && -s secrets/db-app-password ]] || die '缺少试运行配置'
    project=$(cat .pilot-project)
    [[ $project =~ ^cw-pilot-[a-f0-9]{12}$ ]] || die '试运行标记不符'
    for item in "COMPOSE_PROJECT_NAME=$project" "CW_NPM_NETWORK=$network" "PILOT_PROXY=$npm"; do
      grep -Fxq "$item" .env || die '须使用初次安装时的目录、容器名和网络名'
    done
    [[ $mode == refresh || ! -e .pilot-ready ]] || die '已完成初始化，请使用 docker compose start 或 refresh'
    ;;
  *) die '未知操作' ;;
esac
# Only inspect DNS aliases on the selected network. Never connect to another database.
members=$(docker network inspect -f '{{range $id,$c := .Containers}}{{println $id}}{{end}}' "$network")
for id in $members; do
  aliases=$(docker container inspect -f "{{.Name}} {{with index .NetworkSettings.Networks \"$network\"}}{{range .Aliases}}{{.}} {{end}}{{end}}" "$id")
  if [[ " ${aliases#/} " == *" cw-pilot-studio "* || " ${aliases#/} " == *" cw-pilot-api "* ]]; then
    [[ $mode != install && $aliases == "/$project-cw-pilot-studio-1 "* ]] || die '共享网络上已存在同名服务'
  fi
done
if [[ $mode == install ]]; then
  for resource in container volume network; do
    existing=$(docker "$resource" ls -q --filter "label=com.docker.compose.project=$project")
    [[ -z $existing ]] || die '项目名已占用'
  done
  volumes=$(docker volume ls -q)
  networks=$(docker network ls --format '{{.Name}}')
  if grep -q "^${project}_" <<< "$volumes"$'\n'"$networks"; then die '数据卷或网络名已占用'; fi

  server="$registry/classwidget-server@sha256:5c917f342cea3376248eb8396120e712d96a473aaad0a8aa97373c5938e37d39"
  studio="$registry/classwidget-studio@sha256:de1ad3f1164bda8d67c0758657cad0ab7589e356425e991589d2e9c5f1973955"
  pg=postgres:17.12-bookworm
  for image in "$server" "$studio" "$pg"; do
    docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
    [[ $(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$image") == linux/amd64 ]] || die '镜像平台不符'
  done
  # Exercise the actual J1900 CPU before creating any persistent state.
  probe() { docker run --rm --network none --entrypoint "$1" "${@:2}"; }
  probe node "$server" -e 'require("node:crypto").argon2Sync("argon2id",{message:"pilot",nonce:"pilotcheck",parallelism:1,tagLength:32,memory:8192,passes:1})'
  probe caddy "$studio" version
  [[ $(probe postgres "$pg" -V) == *' 17.12 '* ]] || die '需要 PostgreSQL 17.12'
  chmod 700 .
  chmod 755 init-db.sh
  chmod 644 Caddyfile
  mkdir -m 700 secrets
  for file in secrets/db-{admin,app}-password; do
    random_hex 32 > "$file"
    [[ $(wc -c < "$file") == 64 ]] || die '随机密码生成失败'
    chmod 444 "$file"  # Bind-mounted into containers with distinct non-root UIDs.
  done
  printf '%s\n' "$project" > .pilot-project
  cat > .env <<ENV
COMPOSE_PROJECT_NAME=$project
PILOT_PROXY=$npm
CW_NPM_NETWORK=$network
CW_NPM_IP=$ip
CW_HOST=classwidget.example.org
CW_SCHOOL_ID=classwidget-pilot
CW_DB_NAME=classwidget_pilot
SERVER_IMAGE=$server
STUDIO_IMAGE=$studio
POSTGRES_IMAGE=$pg
ENV
else
  if [[ -f .pilot-volume ]]; then
    volume=$(docker volume inspect -f '{{.CreatedAt}} {{index .Labels "com.docker.compose.project"}}' "${project}_database")
    [[ $volume == "$(cat .pilot-volume)" && $volume == *" $project" ]] || die '试运行数据卷身份不符'
  fi
  if ! grep -Fxq "CW_NPM_IP=$ip" .env; then
    sed "s/^CW_NPM_IP=.*/CW_NPM_IP=$ip/" .env > .pilot-env
    mv .pilot-env .env
  fi
fi
compose --profile tools config --quiet
if [[ $mode == refresh ]]; then
  [[ -f .pilot-ready && -s .pilot-volume ]] || die '尚未完成初始化'
  compose up -d --pull never --no-deps --force-recreate cw-pilot-studio
  exit 0
fi
compose up -d --pull never --wait --wait-timeout 180 db
docker volume inspect -f '{{.CreatedAt}} {{index .Labels "com.docker.compose.project"}}' "${project}_database" > .pilot-volume
compose --profile tools run --rm -T --no-deps --pull never admin
counts() {
  compose exec -T db psql -X -v ON_ERROR_STOP=1 -U campus_dba -d classwidget_pilot -Atc \
    'SELECT (SELECT count(*) FROM school),(SELECT count(*) FROM teacher),(SELECT count(*) FROM class),(SELECT count(*) FROM enrollment)'
}
if [[ $(counts) == '0|0|0|0' ]]; then
  unset password confirm
  while true; do
    IFS= read -rsp '设置试运行 admin 密码（12 至 128 位） ' password </dev/tty
    printf '\n'
    IFS= read -rsp '再次输入 ' confirm </dev/tty
    printf '\n'
    if [[ $password == "$confirm" && ${#password} -ge 12 && ${#password} -le 128 ]]; then break; fi
    echo '密码长度或两次输入不符，请重试'
  done
  printf '%s' "$password" | compose --profile tools run --rm -T --no-deps --pull never \
    -e CW_SCHOOL_NAME='ClassWidget 试运行学校' -e CW_BOOTSTRAP_USER=admin admin node dist/cli.js bootstrap
  unset password confirm
fi
[[ $(counts) == '1|1|0|0' ]] || die '学校、教师、班级或学生数量与空白试运行不符'
bash backup.sh classwidget_pilot
compose up -d --pull never --wait --wait-timeout 180 server cw-pilot-studio
compose ps
touch .pilot-ready
echo '试运行初始化完成，1 所学校、1 个管理员 admin、0 班、0 学生。请在 NPM 配置 HTTPS → http://cw-pilot-studio:8080 并开启 WebSockets。'
