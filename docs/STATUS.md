# 0.11.3 · Studio 单日罚值（桌面沿用 0.11.2）

- 班主任或共同班主任在「今日值日 → 本周安排 → 安排罚值」选择原值日日期和罚值日期。默认选下一个上课日，仅替换所选当天，原定组不补排。撤销后恢复常规排班，若先前有手动安排，需重新指定。
- 原组长优先取原值日实际履职人，未确认时取当时显示的带队人。安排时锁定人选，原组长已离组则拒绝。手动和 18 点自动确认均记录履职，不加组长次数、不推进组内轮流。教室仅显示正常值日信息。
- 已在隔离环境验证 Edge 安排及撤销、权限、连续轮换、历史更正、设备展示和 SQLite 跨日重启。未操作校内服务器。
- 仅发布服务端时在 deploy/single/server-release.json 指定新镜像版本、匹配的桌面版本、来源镜像摘要和安装包 SHA256。Actions 复用并校验该安装包。下一次更新桌面品牌版本时会恢复完整构建，请从 0.11.4 或更高版本开始，避免复用已发布镜像标签。

# 0.11.2 · 本地动态壁纸与班级公告滚动

[使用、依赖和验证记录](phase23/heic.md)。安装包附离线解码器，第三方图片由用户自行导入，可按城市日照或逐帧指定时刻播放。多条公告超出可用空间时固定标题，正文以 12 DIP/秒向上循环，首尾停留。单条长文继续分页。升级沿用单容器、原数据目录和课堂锁。

# 0.11.1 · 桌面交互与场景动画修复

[升级、验证与现场排查](phase23/stability-0111.md) · [给其他 AI 的场景制作规范](phase23/scene-spec-for-ai.md)。快捷方式改为后台启动，减少管理入口与同步的相互等待，修复 SVG 动画重绘。沿用单容器和现有数据目录。

# 0.11.0 · 动态场景、一键更新与回收站拖放

[交付说明与验收边界](phase23/README.md)。校内单容器继续使用原挂载。场景由学校管理员维护，客户端按需加载选中模型。首个支持自动退出和重启的客户端为 0.11.0，旧客户端仍需手动安装一次。

# 0.10.4 · 快捷方式点击修复

[升级与验证](phase22/bundled-release.md)。隐藏桌面图标时忽略 Explorer 保留的图标位置，重新显示图标时恢复点击与文件拖放保护。沿用教学包 0.10.2、原布局和校内更新接口。本次不变更服务端数据结构。

# 0.10.3 · 客户端随镜像发布

当前单容器部署见[校内更新和发布流程](phase22/bundled-release.md)。Windows 安装包与 Studio、API 一同发布为固定版本及 stable。J1900 由用户手动修改一次镜像标签，之后使用 Compose 拉取并重建。0.10.2 的手动投放方式仅供历史追溯。

# 0.10.2 · 教室稳定性与校内更新

Windows x64 使用安装包升级。[客户端与服务端说明](phase22/README.md)记录了离线处理、密码窗口、布局保护和校内安装包投放。服务端使用单容器与原 SQLite 数据目录。0.10.1 需手动更新一次。

# Phase 21 · 教室外观与天气

[0.10.0 桌面集成测试版](phase21/README.md)为九个组件增加独立色板、透明和玻璃材质，新增昼夜壁纸和天气卡片，扩展快捷方式。保留 0.9.0 服务端，不需要更新校内服务器。未发布，等待实机验收。

# Phase 20 · 教室桌面与通知提示音

[0.9.0 候选版与验收](phase20/README.md)新增六套壁纸、天气联动、轻动画、快捷方式、翻页时钟及普通和重要通知的提示音。已移除语音合成和模型分发，保留原有通知功能。尚未发布或部署到学校。

# Phase 19 · 本机离线语音试用

分支 `feature/offline-tts`，详见[变更与验收](phase19/README.md)和[部署前检查](phase19/delivery.md)。本机单容器与 Windows 客户端已联调。0.8.0 服务端已通过 GitHub Actions 推送至 Docker Hub，详见 [J1900 升级、Distill 导入与回退](phase19/upgrade-0.8.0.md)。生产部署由用户执行。公开 main 对应 0.7.1 的脱敏快照，完整本机历史不直接推送到公开分支。

# Phase 18 · 课堂显示和现场操作

分支 `codex/phase18-classroom-ux`。参见 [0.7.1 使用说明和试运行升级](phase18/README.md)，[公开构建已完成](https://github.com/frayscc/classwidget/actions/runs/50954582134)。不包含正式发布或现场部署。

- 在 Windows 机器的本地 Docker Desktop 拉取 `frayscc/classwidget:pilot-18.1` 并通过隔离 Compose 测试。另在 17.1 创建虚构学校，切换到 18.1 后使用同一数据目录，原账号可登录，不能重新初始化，日备份与代理 WebSocket 验证通过。
- 65 个 REST 操作、8 种 WebSocket 消息和 24 个样例通过契约校验。46 项业务契约和 10 项后端测试通过。正式构建与隔离 SQLite 的浏览器回归覆盖建校、班级、教学内容、语音能力协商、撤回归档和重载。
- 教学包 51 项测试通过，原版 Vitrine 双主题离屏生成 54 张图。Rust 工作区 340 项通过，显式交互窗口用例 1 项跳过。另运行原生管理界面离屏和嵌入式场景命中验证。Windows 中文 SAPI 仅合成虚构通知到内存，未试听。
- 八组 Studio 浏览器回归通过。课表只读断言限制到课表工作区，避免同时匹配侧栏角色。Windows x64 [0.7.1 校验值](phase18/evidence/SHA256.txt)已复核，安装、升级、卸载在一个独立测试目录按三种启动项配置逐组通过。
- 当前正式桌面宿主仍在运行，未争用其桌面。真实卡片与托盘联动、音箱试听、现场 18 点计次、混合 DPI 和 Windows 10 仍需现场验证。

# Phase 17 · 单容器与 SQLite

2026-12-21 · codex/phase17-single-container · [安装与恢复](phase17/README.md) · [构建记录](https://github.com/frayscc/classwidget/actions/runs/50795539040)

已从 104 个构建文件的独立提交 [25dc303](https://github.com/frayscc/classwidget/commit/25dc303ac0d07f5a5f0a7fea39f803aecb608e1b) 推送 [frayscc/classwidget:pilot-17.1](https://hub.docker.com/r/frayscc/classwidget/tags)。匿名查询和 Docker Desktop 拉取确认 linux/amd64，摘要 `sha256:0d6acb17f8aa66beefea790c99332f70a1ebe8e1d5d9eb7ed733d7f39992bea2`。未改 main、latest、正式版本或 J1900。旧项目仍由用户操作。

| 验证环境 | 结果 |
|---|---|
| Windows Node 和临时数据库 | 后端 9 项通过。覆盖 SQLite 事务、并发建校、重启、撤权、幂等、迁移预览、故障回滚、升级备份、按上海日期留存 7 份及恢复，并回归旧 PostgreSQL 路径。 |
| 60 个虚构班级，各 49 人 | 最终本机单账号 HTTP 测试同时发起 60 次独立考勤写入，全部成功，p95 476 ms。5 波竞争共 300 请求，60 成功、240 个预期 409。另一次同时建立 300 个连接出现回环连接拒绝，未验收该规模。 |
| 既有教学契约 | 65 个 REST 操作、8 种 WS 消息和 24 份样例检查通过，41 项测试通过。单校安装扩展由 server/test/phase17.test.mjs 独立覆盖。 |
| Edge + 单进程 NestJS + 临时 SQLite | 建校、第二页竞争、登录、激活、任职、名单、校历、课表、倒计时、通知、分时考勤与模拟设备交互通过。保留桌面协议、业务页面和插画。 |
| 本地容器、最小源码快照及拉回的公开镜像 | 模拟同网代理、错误 Host 与协议、非代理拒绝、管理员创建、静态资源、/me、WebSocket 订阅、自动备份、去除初始化码后从 ./data 重建通过。 |
| 现场待验 | J1900 性能、真实 NPM HTTPS/WSS、校园访问隔离、实际 Windows 设备和备份异机恢复。未将本机测试当作真实教室吞吐量。 |

复测时在已安装依赖的集成工作树运行 `npm --prefix server run build`、`npm --prefix server test`，设置 `CW_PHASE17_FULL_LOAD=1` 可复跑 60 班测试。Studio 见 [前端手册](../studio/README.md)。本机镜像可用 `docker buildx build --platform linux/amd64 --load -f deploy/single/Dockerfile -t cw-local:phase17 .` 构建，再运行 `pwsh -NoProfile -File deploy/test-single.ps1`。测试脚本仅用于本机 Docker Desktop，需要已缓存 node:24-bookworm-slim 和 server 依赖。

以下为历史验收存档。

# Phase 16 · Docker Hub 试运行

2026-12-21 · [单文件 Compose、登录与切换](phase16/README.md) · [GitHub Actions](https://github.com/frayscc/classwidget/actions/runs/50790750762)

- 用户已在 J1900 启动旧方案。NPM 上游主机名中多余制表符导致的 502 已由用户纠正。已看到登录页，学校 ID 为 `classwidget-pilot`，账号 `admin`。尚未确认实际登录和教室配对。
- 独立分支 `codex/pilot-20261221-1` 的唯一提交 `f7869dcd2d36ce30c50de876f65d237fa95df27b` 仅含公开构建输入和工作流。默认分支仍为 `c4dc423`。本地 Windows 曾收到 insufficient_scope，已改由 GitHub Actions 推送，公开读取两个标签成功。
- Docker Hub 的 `frayscc/classwidget-server:pilot-20261221.1` 摘要为 `sha256:71ee9f592e2b3ea87fbcd4af97655769851f43176ac4227d208fadf4e08e6669`，`frayscc/classwidget-studio:pilot-20261221.1` 摘要为 `sha256:a5f83156e30fbcff0e4f10f5c047b09561288101abe232b85565df53338cebfd`。只推送试运行标签。未在 J1900 切换、停机、删卷或接触生产数据库。
- 新部署根目录仅需 docker-compose.yml、.env、data/。原项目清理脚本仅在隔离环境模拟验证，未执行现场删除。已用 Docker Hub 镜像实测自定义学校 ID test.class_01 的空库初始化、登录、WebSocket 及重建后登录。本机隔离环境测试通过。旧版方案留在 [历史手册](phase16/legacy-pilot.md) 用于回退。以下是 Phase 15 留档。

# Phase 15 · 轻量教室端和整体验收

2026-12-21 · codex/phase15-readiness · [上手与图例](phase15/README.md) · [复测命令](DEVELOPMENT.md) · [Phase 14 留档](phase14/STATUS.md)

基于 7c72de9。Studio 07d5ade，服务端 2e76e08，部署预检 50e6c56，Windows 宿主 3229c74，管理窗口 9b86b1a，权限、教学包与集成测试 8e98176。内部测试版本为 0.7.0，未正式发布。

## 已验证

| 范围 | 结果及边界 |
|---|---|
| Studio | 类型检查及生产静态构建，全部 10 组 Edge 脚本通过。覆盖日常值日、分组排班、角色与历史、课表、校历、倒计时、通知、双时段考勤和真实传输。Vite 仍提示主脚本约 534 kB，gzip 后约 168 kB |
| 契约和服务 | 2.4.0 覆盖 65 个 REST 操作、8 种 WebSocket 消息与 24 份样例。41 项规则及 Mock 回归通过。临时 PostgreSQL 验证并发冲突、回滚、隔离及重启。30 次发布至服务端测试设备回执 p50 为 251 ms，p95 为 267 ms，无失败 |
| 多班历史 | [四个 49 人班、两学期](phase15/evidence/readiness.json)复测中，设备展示读取 p95 从 1555 ms 降至 142 ms。此项只测读取，不含 Windows 渲染和回执 |
| 教学包 | 检查、真实构建、打包及 48 项测试通过。原版 Vitrine 输出 18 张双主题离屏图。对照 0.6.1，归档仅说明、清单、考勤脚本有变化 |
| Windows 11 | 格式检查、Clippy 通过。334 项 Rust 测试通过，1 项旧值日手工窗口夹具忽略。重点覆盖旧教学写入拒绝、布局仅允许外观选项、旧包升级、等待状态、前导零、名单过期及换班。管理窗口 720×460 与 980×680 各 11 张原生离屏图，[抽查样例](phase15/README.md#验收图例) |
| Windows 三端 | [Edge → NestJS → PostgreSQL → 隔离调试宿主](phase15/evidence/windows-debug.json)验证两班配对、发布和回执、通知横幅、拒绝过期操作、手动迁移、[网页与设备双向考勤](phase15/evidence/studio-attendance.png)、断网重启、撤权及换班。调试宿主早于窄窗口历史摘要换行和组件说明更新。设备登记走宿主权限接口，未在实际课堂手动点按键盘 |
| 0.7.0 优化版 | [打包 EXE 的完整三端回归](phase15/evidence/windows-release.json)使用虚构数据与回环网络。两张课表卡、两张倒计时卡、三张考勤卡及校历、值日和通知完成联调，验证跨班、历史迁移、断网重启和撤销。30 次课表发布到设备回执 p50 为 1988 ms，p95 为 2126 ms。30 次值日发布 p50 为 2024 ms，p95 为 2120 ms。共 60 次无失败。测量包括回执轮询。重要横幅专项操作使用调试宿主 |
| Classroom Lock | [隔离调试宿主复测](phase15/evidence/lock.json)覆盖启动默认锁定、失败退避、旧会话、旧面板写入、改密、重启和真实空闲。第 295 秒仍解锁，第 301.58 秒已锁定，轮询未续期。首次计时在 210 至 240 秒内遇到 Windows 锁屏，未用作正常空闲样本。另一次调试采样因会话失效被拒绝，未计入延迟结果 |
| Windows x64 测试包 | [SHA256](phase15/evidence/SHA256.txt)。EXE 为 0.7.0，内嵌教学包与独立归档字节一致。便携包 7 个文件与目录逐一对比，说明与组件包一致。三组隔离 NSIS 安装、覆盖升级、卸载和无关文件保留通过。[优化版旧布局回归](phase15/evidence/legacy-lock.json)覆盖备份、课表绑定、旧命令拒绝和重启。缺少早期三个独立组件归档，旧三包迁移只测布局夹具，未用实际用户目录 |
| Docker | 源码 2e76e08 在 Windows 构建 linux/amd64 镜像。隔离项目 cw-phase10-test-2be13009 通过临时 Registry 推送、摘要和分层校验、Caddy HTTPS/WSS、Studio 资源、登录、日历、课表、倒计时、通知确认、考勤、备份、新库恢复及同版本升级。另有 5 项只读预检测试通过 |

## 现场边界

- [校内清单](DEPLOYMENT.md)和[操作手册](../deploy/README.md)仅用于准备。未访问 J1900、正式 Registry 或生产数据库，未推送正式镜像、发布正式版本或合并 main。临时镜像和演练数据不用于部署。
- 仍需授权后检查校内 DNS、证书链与终端信任、访问控制、镜像拉取、J1900 资源与并发、跨版本回退、真实教室网络和后排可读性。未覆盖 Windows 10 22H2、混合 DPI、实体触屏、睡眠恢复及真实班级人工操作。
