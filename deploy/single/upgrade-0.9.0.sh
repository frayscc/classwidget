#!/usr/bin/env bash
# Run as the owner of the J1900 deployment. Only the official 0.9.0 image is accepted.
set -Eeuo pipefail
umask 077
fail() { echo "$*" >&2; exit 1; }
[[ $(id -u) = 0 ]] || fail '请使用原部署的 root 账号。'
cd "$HOME/docker/classwidget"
[[ ! -L "$HOME/docker/classwidget" && -f docker-compose.yml && ! -L docker-compose.yml &&
   -f .env && ! -L .env && -d data && ! -L data && -s data/classwidget.db && ! -L data/classwidget.db ]] ||
  fail '请核实原 docker-compose.yml、.env 和 ./data/classwidget.db。'
exec 9< docker-compose.yml
flock -n 9 || fail '已有升级程序运行。'
dc() { docker compose -f docker-compose.yml "$@"; }
image=frayscc/classwidget:0.9.0
digest=sha256:7751af0ab4fc9f4bf493be3a8f08238af5356c132d5df955acd5863d646053f7
[[ $(dc config --services) = classwidget ]] || fail '仅支持单容器方案。'
old=$(dc config --images)
case "$old" in
  frayscc/classwidget:pilot-17.1|frayscc/classwidget:pilot-18.1|frayscc/classwidget:0.8.0|"$image") ;;
  *) fail "非预期镜像 $old，未更改服务。" ;;
esac
cid=$(dc ps -q classwidget)
[[ -n "$cid" && $(docker inspect -f '{{.Config.Image}}' "$cid") = "$old" ]] || fail '请检查当前运行镜像与 Compose 配置。'
mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Source}}{{end}}{{end}}' "$cid")
[[ "$mount" = "$(cd data && pwd -P)" ]] || fail '当前容器的数据目录不匹配。'
docker pull "$image"
docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image" |
  sed 's|^docker.io/||' | grep -Fx "frayscc/classwidget@$digest" >/dev/null || fail '镜像摘要不匹配。'
expected=$(docker image inspect -f '{{.Id}}' "$image")
[[ -n "$expected" ]] || fail '未找到本地镜像。'

# Both original ZipVoice and Distill 1.0.0. Check actual bytes as well as filenames.
hashes=(
fb57eff934f18082f9e8af8bc217b2ec296d2ea763ad3f2907a7486ef51f7712
85e9b4c4a23e1464070fc72701d21a84b5df55aa182db3e5a24a33bed6cb831f
8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a
c94b049d970e971acdc2a7e5e7b23ca594222a9d640e417c711f2ad1e7bb7d46
ce98c1afc5f7a20c2484dffdd68a1fff0a4a2cc707328833750c4476c37cdbda
1640fc5b5b9ac653d67c8222164f87ab9cc0625e70a7c3ba87a7de7373321475
bcb3b970e384161c4d634f0bb9e999ff1c471b34c9bc0b1049a5014065ed3cc0
3cc2e08a96610d7ea1b227398e97cdbbe0414499741d3aec0b8113db2a2ab251
f2de9a761a85e5ddd125dee6e05bad1c7ee92c11b83b4d775dab216a6aa41379
f91ad9eb4c774b04b1a7f20b8c1ecaf4d33e2cd69bdf560098abce5a94eb76ec
)
matches() {
  [[ -f "$1" && ! -L "$1" ]] || return 1
  local sum
  sum=$(sha256sum < "$1") || return 1
  [[ "$sum" = "$2  -" ]]
}
blobs_ok() {
  [[ -d data/tts/blobs && ! -L data/tts && ! -L data/tts/blobs ]]
}
exclude=()
if blobs_ok; then
  for h in "${hashes[@]}"; do
    if matches "data/tts/blobs/$h" "$h"; then
      exclude+=("--exclude=data/tts/blobs/$h")
    fi
  done
fi
if [[ "$old" != "$image" ]]; then
  [[ $(grep -Fc "$old" docker-compose.yml) = 1 ]] || fail '镜像行与模板不匹配。'
  backup=$(mktemp -d "$HOME/docker/classwidget-backup-0.9.0-XXXXXXXX")
  cp -p docker-compose.yml .env "$backup/"
  sed "s|$old|$image|" docker-compose.yml > "$backup/next.yml"
  [[ $(docker compose --project-directory "$PWD" -f "$backup/next.yml" config --images) = "$image" ]] ||
    fail '新版配置校验失败。'
  echo "升级前备份目录 $backup（不含已验证的语音模型文件）"
  trap 'dc start classwidget >&2 || true' EXIT
  dc stop -t 60 classwidget
  [[ $(docker inspect -f '{{.State.Running}}' "$cid") = false ]]
  tar -cf "$backup/data.tar" "${exclude[@]}" data
  tar -tf "$backup/data.tar" data/classwidget.db >/dev/null
  touch "$backup/backup-complete"
  trap - EXIT
  trap 'echo "升级中断，未自动回退数据库。备份在 $backup" >&2' ERR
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
[[ "$ready" = true ]] || fail '服务未就绪，未清理模型。请检查 docker compose logs --tail 40 classwidget。'
now=$(dc ps -q classwidget)
[[ -n "$now" && $(docker inspect -f '{{.Image}}' "$now") = "$expected" &&
   $(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Source}}{{end}}{{end}}' "$now") = "$mount" ]] ||
  fail '新版镜像或数据目录与预期不符，未清理。'
dc ps classwidget
count=0
clean_one() {
  local file=$1
  if matches "$file" "$2"; then
    rm -- "$file"
    count=$((count+1))
  elif [[ -e "$file" || -L "$file" ]]; then
    echo "保留未匹配或链接文件 $file"
  fi
}
if blobs_ok; then
  for h in "${hashes[@]}"; do clean_one "data/tts/blobs/$h" "$h"; done
fi
clean_one "$HOME/docker/classwidget-0.8.0-j1900.tar" 668b951ec90ccb7c6a0289d5eecd72b12504a5717f2ac8f354d55523e5420187
for dir in "$HOME/docker" "$HOME/docker/classwidget-0.8.0"; do
  if [[ -d "$dir" && ! -L "$dir" ]]; then
    clean_one "$dir/zipvoice-distill-1.0.0.tar" b29a167cc2c9c9d1b68bdb47e7f82fd770bf28503a9dd2da931a5f6decd43a3c
    clean_one "$dir/zipvoice-1.0.0.tar" dbec2db2987fd645c11f4d166057c59ac783ad52231c39b5f5b4d399add51c45
  fi
done
echo "ClassWidget 0.9.0 就绪。清理 $count 个已核验的模型文件和安装归档，录音和已有备份保留。"
