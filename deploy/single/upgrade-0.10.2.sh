#!/usr/bin/env bash
# Run next to the verified Windows installer, manifest.json and image-digest.txt.
set -Eeuo pipefail
umask 077
fail() { echo "$*" >&2; exit 1; }
src=$(cd "$(dirname "$0")" && pwd -P)
image=frayscc/classwidget:0.10.2
exe=ClassWidget-0.10.2-Setup.exe
digest=$(tr -d '\r\n' < "$src/image-digest.txt")
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || fail '镜像摘要无效。'
[[ $(id -u) = 0 ]] || fail '请使用原部署的 root 账号。'
cd "$HOME/docker/classwidget"
[[ ! -L "$HOME/docker/classwidget" && -f docker-compose.yml && ! -L docker-compose.yml &&
   -f .env && ! -L .env && -d data && ! -L data && -s data/classwidget.db && ! -L data/classwidget.db ]] ||
   fail '没有找到现有的单容器 SQLite 部署。'
exec 9< .
flock -n 9 || fail '已有升级程序运行。'
dc() { docker compose -f docker-compose.yml "$@"; }
[[ $(dc config --services) = classwidget ]] || fail '服务名不匹配。'
old=$(dc config --images)
case "$old" in
  frayscc/classwidget:0.9.0|"$image") ;;
  *) fail "当前镜像 $old 不在本次升级范围内。未更改服务。" ;;
esac
dest=data/updates/windows-x64
for d in data/updates "$dest"; do
  [[ ! -L "$d" && ( ! -e "$d" || -d "$d" ) ]] || fail '分发目录无效。'
done
for f in "$exe" manifest.json; do
  [[ -f "$src/$f" && ! -L "$src/$f" && ! -L "$dest/$f" ]] || fail '请核实安装文件。'
  if [[ -e "$dest/$f" ]]; then
    cmp -s "$src/$f" "$dest/$f" || fail "已存在不同版本的 $f，请先核实。"
  fi
done
cid=$(dc ps -q classwidget)
[[ -n "$cid" && $(docker inspect -f '{{.Config.Image}}' "$cid") = "$old" ]] || fail '请先核对当前运行镜像。'
mountpoint() { docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Source}}{{end}}{{end}}' "$1"; }
[[ $(mountpoint "$cid") = "$(cd data && pwd -P)" ]] || fail '数据目录与运行实例不匹配。'
docker pull "$image"
docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image" |
  sed 's|^docker.io/||' | grep -Fx "frayscc/classwidget@$digest" >/dev/null || fail 'Docker Hub 镜像摘要不匹配。'
expected=$(docker image inspect -f '{{.Id}}' "$image")
docker run --rm --network none --read-only --entrypoint node -v "$src:/release:ro" "$expected" -e '
  const fs=require("fs"), m=require("/release/manifest.json");
  const b=fs.readFileSync("/release/ClassWidget-0.10.2-Setup.exe");
  if(m.version!=="0.10.2"||b.length!==m.size||require("crypto").createHash("sha256").update(b).digest("hex")!==m.sha256)process.exit(1)'
if [[ $old != "$image" ]]; then
  backup=$(mktemp -d "$HOME/docker/classwidget-backup-0.10.2-XXXXXXXX")
  cp -p docker-compose.yml .env "$backup/"
  sed 's|frayscc/classwidget:0\.9\.0|frayscc/classwidget:0.10.2|g' docker-compose.yml > "$backup/next.yml"
  [[ $(docker compose --project-directory "$PWD" -f "$backup/next.yml" config --images) = "$image" ]] ||
    fail '新版配置校验失败。'
  echo "备份目录 $backup"
  trap 'dc start classwidget >&2 || true' EXIT
  dc stop -t 60 classwidget
  [[ $(docker inspect -f '{{.State.Running}}' "$cid") = false ]]
  tar -cf "$backup/data.tar" data
  tar -tf "$backup/data.tar" data/classwidget.db >/dev/null
  trap - EXIT
  trap 'echo "升级中断，请检查日志和备份 $backup。未自动覆盖数据库。" >&2' ERR
  cp "$backup/next.yml" docker-compose.yml
  dc up -d --no-deps --pull never classwidget
  trap - ERR
fi
ready=false
for i in {1..60}; do
  if dc exec -T classwidget node -e "fetch('http://127.0.0.1:8080/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 2
done
[[ $ready = true ]] || fail '服务未就绪，请检查 docker compose logs --tail 40 classwidget。'
now=$(dc ps -q classwidget)
[[ -n "$now" && $(docker inspect -f '{{.Image}}' "$now") = "$expected" &&
   $(mountpoint "$now") = "$(cd data && pwd -P)" ]] || fail '新容器或数据目录校验失败。'
for d in data/updates "$dest"; do
  if [[ ! -d "$d" ]]; then mkdir -m 755 "$d"; fi
done
for f in "$exe" manifest.json; do
  tmp=$(mktemp "$dest/.staging-XXXXXXXX")
  install -m 644 "$src/$f" "$tmp"
  cmp "$src/$f" "$tmp"
  mv -T "$tmp" "$dest/$f"
done
dc exec -T -u node classwidget test -r /app/data/updates/windows-x64/manifest.json
dc exec -T -u node classwidget test -r "/app/data/updates/windows-x64/$exe"
echo 'ClassWidget 0.10.2 服务就绪，校内安装包已投放。'
