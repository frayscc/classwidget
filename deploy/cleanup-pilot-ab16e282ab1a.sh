#!/usr/bin/env bash
# J1900 only. Run in Bash or paste the complete block, including parentheses.
(
  set -euo pipefail
  fail() { printf '已停止：%s\n' "$*" >&2; exit 1; }
  project=cw-pilot-ab16e282ab1a
  dir="$HOME/docker/classwidget"
  [[ $HOME == /root ]] || fail '请使用原来安装的 J1900 root 账户'
  [[ ! -L "$dir" && ! -L "$HOME/docker" ]] || fail '目录是符号链接'
  if [[ ! -e $dir ]]; then echo '原部署目录已不存在，没有执行删除。'; exit 0; fi
  cd -P -- "$dir"
  [[ $PWD == "$dir" ]] || fail '路径不符'
  [[ -f .pilot-project && -f .pilot-volume && -f .env && -f compose.yaml ]] || fail '不是上次安装的目录'
  [[ $(cat .pilot-project) == "$project" ]] || fail '项目标记不符'
  grep -Fxq "COMPOSE_PROJECT_NAME=$project" .env || fail '项目名不符'
  grep -Fxq 'CW_DB_NAME=classwidget_pilot' .env || fail '数据库名不符'
  [[ $(sha256sum compose.yaml) == 'd44320ba8698263dbb4c1881481d5ac0f3b03ccc44b6fe7fc92650001c4789d4  compose.yaml' ]] || fail '原 compose.yaml 已变更'
  shopt -s dotglob nullglob
  files=()
  for f in * secrets/* backups/*; do
    [[ ! -L $f ]] || fail "存在符号链接 $f"
    case "$f" in
      secrets|backups) [[ -d $f ]] || fail "$f 类型不符"; continue ;;
      .env|.pilot-project|.pilot-volume|.pilot-ready|.pilot-env|compose.yaml|install.sh|init-db.sh|backup.sh|Caddyfile|secrets/db-admin-password|secrets/db-app-password) ;;
      *) [[ $f =~ ^backups/classwidget_pilot-[0-9]{8}T[0-9]{6}Z-[0-9]+\.dump(\.sha256)?$ ]] || fail "请先核对额外文件 $f" ;;
    esac
    [[ -f $f ]] || fail "文件类型不符 $f"
    files+=("$f")
  done
  unset DOCKER_CONTEXT DOCKER_HOST COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_PROFILES COMPOSE_PROJECT_NAME
  export DOCKER_HOST=unix:///var/run/docker.sock
  label="com.docker.compose.project=$project"
  volumes=$(docker volume ls -q)
  for suffix in database edge_data edge_config; do
    volume="${project}_$suffix"
    if grep -Fxq "$volume" <<< "$volumes"; then
      owner=$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$volume")
      [[ $owner == "$project" ]] || fail "卷 $volume 不属于原项目"
      if [[ $suffix == database ]]; then
        created=$(docker volume inspect -f '{{.CreatedAt}}' "$volume")
        [[ "$created $owner" == "$(cat .pilot-volume)" ]] || fail '数据库卷身份不符'
      fi
    fi
  done
  grep '^CW_NPM_NETWORK=' .env || fail '未找到原网络名'
  docker compose --env-file .env -f compose.yaml -p "$project" --profile tools down --volumes --timeout 90
  for type in container volume network; do
    options=(-q --filter "label=$label")
    if [[ $type == container ]]; then options+=(-a); fi
    leftover=$(docker "$type" ls "${options[@]}")
    [[ -z $leftover ]] || fail "仍有 $type 资源，保留部署文件"
  done
  rm -- "${files[@]}"
  for d in backups secrets; do if [[ -d $d ]]; then rmdir -- "$d"; fi; done
  cd "$HOME/docker"
  rmdir -- classwidget
  echo '已删除旧 ClassWidget 试运行容器、项目专用网络、数据卷、备份及部署目录。NPM、Registry 和镜像保持不变。'
)
