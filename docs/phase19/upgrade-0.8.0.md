# ClassWidget 0.8.0 · J1900 升级与模型部署

[构建记录](https://github.com/frayscc/classwidget/actions/runs/50971325252) · [Docker Hub](https://hub.docker.com/r/frayscc/classwidget/tags?name=0.8.0)

## 变更与准备

- 仅供校内非商业使用。单容器增加音色管理、FFmpeg、预置男女合成音色和模型分发，SQLite 结构从 2 升至 3。合成在 Windows 教室电脑进行。保留学校、账号、绑定、原域名、NPM 网络与原有端口设置。
- 镜像 `frayscc/classwidget:0.8.0`，linux/amd64，摘要 `sha256:79196dd715ad1f796838b514bccc7ec34e304c74e07b10e54a57e9ac58405414`。
- 校内独立分发包 `zipvoice-distill-1.0.0.tar`，SHA256 `b29a167cc2c9c9d1b68bdb47e7f82fd770bf28503a9dd2da931a5f6decd43a3c`。保留包内许可与使用声明。模型不随镜像推送。
- 适用于原 root 用户、Docker Compose v2、运行中的单服务 classwidget，使用原版 docker-compose.yml、.env 和 ./data。支持 pilot-17.1、pilot-18.1，已运行同一 0.8.0 可重新导入模型。先保留旧镜像。上传解包和拉取镜像后，磁盘应另有整份 data 的空间及至少 1 GiB 余量。升级安排在无人操作的时段。
- 以下命令仅由部署者在 J1900 运行。将 classwidget-0.8.0-j1900.tar 传到 /root，按交付时给出的 SHA256 校验。若已经解包且内容未改，可直接执行最后一行。

```bash
cd ~
tar -xf classwidget-0.8.0-j1900.tar
bash ~/classwidget-0.8.0/upgrade.sh
```

脚本校验模型和镜像、核对现有挂载，停服后备份到独立的 ~/docker/classwidget-backup-0.8.0-XXXXXXXX 目录。记下打印的完整路径。备份含密码配置和密钥，请限制访问。只替换 Compose 镜像行，启动并检查就绪后导入 7 个模型文件到 ./data/tts。等待 `Default: ZipVoice Distill 1.0.0` 和服务状态。导入失败先检查磁盘与校验结果，不要删除 data。服务已健康时可单独重试。

```bash
cd ~/docker/classwidget
docker compose exec -T --user node classwidget sh /app/import-distill.sh < ~/classwidget-0.8.0/zipvoice-distill-1.0.0.tar
docker compose ps
```

使用原网址登录 Studio，核对学校、班级、绑定和音色管理。0.8.0 客户端解锁后进入语音播报，启用并同步，首次下载约 184 MiB。确认选择 ZipVoice Distill 后试听，下载完成后断网再试听。通知自动播报单独开启，默认关闭。原来已经选用其他模型的终端请核对选择。

## 回退

若仅模型导入失败，优先按上文重试。若服务升级失败，先在部署目录查看 `docker compose logs --tail 40 classwidget`。旧镜像应配套升级前数据库。以下步骤将恢复到停服备份时点，升级后新增的数据单独留存，不会自动合并。脚本未修改 .env，回退沿用它。先核实备份路径和磁盘余量。需要原镜像仍在本机。

```bash
(
  set -eu
  umask 077
  cd "$HOME/docker/classwidget"
  read -rp '升级时打印的完整备份目录 > ' backup
  test -f "$backup/backup-complete" && test -s "$backup/data/classwidget.db" || exit 1
  test -s "$backup/docker-compose.yml"
  old=$(docker compose --project-directory "$PWD" -f "$backup/docker-compose.yml" config --images)
  docker image inspect "$old" >/dev/null
  keep=$(mktemp -d "$HOME/docker/classwidget-before-rollback-XXXXXXXX")
  echo "升级后资料保留在 $keep"
  cp -a "$backup/data" "$keep/restored"
  docker compose stop -t 60 classwidget
  mv data "$keep/data"
  mv "$keep/restored" data
  cp -p "$backup/docker-compose.yml" docker-compose.yml
  docker compose up -d --pull never classwidget
  docker compose ps
)
```
