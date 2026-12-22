# ClassWidget Phase 17 · J1900 单容器试运行

本次使用 `frayscc/classwidget:pilot-17.1`，仅用于试运行。一个进程提供 Studio 网页、API、WebSocket 和 SQLite。保留 Nginx Proxy Manager（NPM）处理 HTTPS。无需单独部署 Caddy、PostgreSQL 或初始化工具。

## 安装

1. 先核对旧实例。旧的 `cw-pilot-studio` 不能与新容器同时使用同一网络别名。若上次的 PostgreSQL 试运行还在使用，请先确定已不需要旧数据，再按[旧实例说明](../phase16/README.md)单独处理。不要在已有 compose.yaml 或旧数据库的目录直接启动。新镜像不迁移 PostgreSQL，也不会主动删除旧数据。
2. 将部署包解压到 J1900 的 `~/docker/`，使 `~/docker/classwidget/` 仅有 [docker-compose.yml](../../deploy/single/docker-compose.yml) 和 `.env`。手动部署可将 [.env.example](../../deploy/single/.env.example) 复制为 `.env`。首次启动会自动创建 `data/`。选择本机磁盘，不要用 SMB 或 NFS 共享目录。
3. 运行 `docker inspect npm --format '{{range $n, $_ := .NetworkSettings.Networks}}{{println $n}}{{end}}'` 核对已有网络。编辑 `.env` 后再启动。

| 变量 | 填写方式 |
|---|---|
| SCHOOL_ID | 例如 `school01`。1 至 128 个字符，首位英文字母或数字，后续可含下划线、点、波浪线或短横线。首次建校后固定。 |
| SCHOOL_NAME | 登录页展示的学校名称，最多 100 个字符。修改后重建容器生效。 |
| PUBLIC_URL | `https://classwidget.example.org`，不带末尾斜线。 |
| NPM_NETWORK | 已有 NPM 网络名。模板按示例填了 `npm`，以现场为准。 |
| NPM_CONTAINER | 原代理容器名 `npm`。 |
| CW_SETUP_TOKEN | 首次启动前在本机设置随机码，12 至 256 个字符。可用 `openssl rand -hex 24` 生成。切勿发送到聊天、加入 Git 或复用管理员密码。 |

```bash
cd ~/docker/classwidget
chmod 600 .env
docker compose pull
docker compose up -d --wait
docker compose ps
```

Compose 通过相对路径将 `./data` 挂载到 `/app/data`。首次启动会对 root 拥有的该目录设置 0700 并转交容器里的 node 用户（UID 1000），再降权启动应用。只挂载专用目录。已有目录需允许该用户写入。没有主机端口映射，镜像仅面向 Linux amd64。

## 登录与核对

NPM 原站点可继续使用 `http`、主机名 `cw-pilot-studio`、端口 `8080`。也可用服务名 `classwidget`。主机名栏不含空格或制表符。保留 Websockets Support、有效证书、Force SSL 及 Host、X-Forwarded-Proto、X-Real-IP 头。校内和校外可达性仍由现有网络边界控制。

打开 [Studio](https://classwidget.example.org)，核对学校，填写一次性初始化码、管理员账号和两遍密码。管理员密码须为 12 至 128 个字符，并与初始化码不同。成功后自动回到登录，教师只填账号、密码。首次管理员负责建班、邀请和分配角色，未导入任何历史班级。

成功后将 `.env` 中的 `CW_SETUP_TOKEN=` 留空，再执行 `docker compose up -d --wait`。当前库不再接受二次初始化，即使更换初始化码也不能用它重置密码。需要重建容器才能移除旧容器环境中的值。不要把完整的 `docker compose config` 输出或容器环境发给他人。

试运行验收建议依次核对首次管理员、教师激活、班级权限、学生名单、考勤启用、教室配对、发布和设备回执、断网与重连。请同时验证校外网络无法访问。若沿用旧域名而旧设备存在原校绑定，先在设备端核实并解除旧绑定，再为新班配对。

## 数据和恢复

- 本地数据库为 `data/classwidget.db`，应用自动管理 WAL、共享内存文件和实例锁。仅允许一个服务实例使用同一目录，不要在线删除锁或把活跃的主文件单独当作完整备份。
- 建校后生成当天快照。应用按上海日期每分钟检查一次，跨日或错过当天备份后启动时创建 `data/backups/daily-YYYY-MM-DD.db`，保留最近 7 份。自动迁移数据库前生成独立的 `preupgrade-*.db`，不会被日备份轮换清理。定期核对磁盘空间，将备份另存到受保护的其他设备。
- 恢复时先 `docker compose stop`。完整保留当前 data 目录，在新的空 data 目录将选定快照复制为 classwidget.db，使用原 SCHOOL_ID，确保目录和数据库允许 UID 1000 读写。不要混入另一份数据库的 WAL 文件。再运行 `docker compose up -d --wait`，核对账号、名单、记录和教室状态。
- 查看状态用 `docker compose ps`，查看日志用 `docker compose logs --tail 50`。若启动提示学校 ID 不匹配，恢复原 ID。若提示旧 PostgreSQL 目录，另选空目录。403 时检查代理容器名、共享网络及 HTTPS 请求头，421 时检查域名。502 时核对代理主机名、网络、容器状态与 8080 端口。
- 升级前核对备份和新镜像标签。此版本固定试运行标签，只有改成新的已验收标签后才会升级。先拉取再运行 `docker compose up -d --wait`。若升级涉及数据库结构变化，回退时必须同时恢复升级前的备份。
