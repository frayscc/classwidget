# Phase 18 · 课堂显示和现场操作

Windows 客户端 0.7.1 与 [单容器 pilot-18.1](https://hub.docker.com/r/frayscc/classwidget/tags) 配套试运行。保留原数据目录、连接、布局、密码和教学组件实例。客户端升级后首次解锁时更新内嵌教学包。

## 已有 Phase 17 单容器的升级

在 J1900 的 `~/docker/classwidget` 下核对当前镜像和 [SQLite 备份](../phase17/README.md)。原来已使用 `./data`、单个 classwidget 服务时，只改 [docker-compose.yml](../../deploy/single/docker-compose.yml) 的镜像行。保留原 .env、学校 ID、数据挂载及代理，已建校无需再次输入初始化码。

```yaml
    image: frayscc/classwidget:pilot-18.1
```

```bash
cd ~/docker/classwidget
docker compose pull classwidget
docker compose up -d --wait classwidget
docker compose ps
```

保留升级前的 Compose 文件和备份。若需回退，应停机保留当前目录，使用配套的旧标签和升级前备份恢复，避免用旧版写入新格式数据。

[公开构建](https://github.com/frayscc/classwidget/actions/runs/50954582134)采用独立无父提交 [a301cf0](https://github.com/frayscc/classwidget/commit/a301cf08045d2b4c998df8a518c51365f0617a2d)。Docker Hub 的 linux/amd64 镜像摘要为 `sha256:5f661420a6149c1296d8eb465398d3ec111b1cceebc6c4446cf92a9da4594492`。未改 main、latest、J1900 或生产库。

## 教师操作

- 首页显示班级、同步、配对和本机安全，连接详情按需展开。打开「桌面组件 → 对应倒计时 → 设置」选择班级事件。移除旧记录与本地迁移入口，原文件保留。
- 桌面值日按可用尺寸排列组员。标签内角标为本轮累计，含 0 次，可在组件设置关闭。联网解锁后点当天组员，在确认框核对姓名、学号和日期。仅修改今天，不改未来固定人选。已经确认过的去 Studio 更正。登记逃值日可用托盘。
- Studio 分组排班进入多选，勾选学生后点目标组「分到本组」或「组长次数 +1」。可以撤销，统一保存后生效。批量调整不生成虚假的履职明细。
- 学校时间 18 点按当时显示的带队人自动计次，包括请假者。人工已确认或当天已明确撤销的不会重记，未排班、无组长不记。系统每分钟检查，班级操作也会先结算。升级前的日期不追补。详见[值日规则](../phase10/duty-rules.md)。
- 考勤分上午和下午，按请假、迟到集中列名。通知依次显示置顶、重要和普通内容。空间不足时考勤和公告每 12 秒切换一页。课表保持静态。尺寸预算按字形估算，非逐个读取系统字体像素。
- 在重要提醒中勾选「语音播报」。支持的教室电脑按内容版本朗读一次标题和正文，优先 Windows 本机中文语音。使用当前音量，不自动解除静音。撤回或内容失效后，客户端在获知变更时停止原播报。只更改置顶顺序不会重播。关闭、听到播报都不会代替点击确认。
- 班主任可归档本班撤回的通知，任课教师可归档自己已撤回的普通通知。从通知状态选择「已归档」查询，按每页 50 条浏览。归档不更改教室显示版本。

## 现场验收

本机持续运行着用户原宿主。离屏图、原生点击命中测试与 SAPI 内存合成均不代表真实教室操作。更新后核对以下项目。

1. 正常退出旧客户端，保留原数据目录，完成安装后首次解锁。在首页核对班级、同步结果和倒计时事件。查看组件列表的预览与桌面是否同色，竖卡应在统一横框内展示顶部。
2. 在测试班点击组员，确认前锁定或改变排班，旧请求不得生效。正常解锁后换组长，核对当天显示、18 点自动确认和次日轮换。
3. 发布勾选播报的重要通知，核对音箱、置顶、多页、撤回、归档与确认回执。确认语音不重复。另测 Windows 10、混合 DPI 和真实投影距离。

## 本地验证图

样例均为虚构班级。下表不含真实教室桌面截图。

| 环境 | 记录 |
| --- | --- |
| 原版 Vitrine 离屏 | [值日 8×2](evidence/duty-light-8x2.png) · [值日 4×2](evidence/duty-dark-4x2.png) · [常规考勤](evidence/attendance-light-8x4.png) · [考勤多页](evidence/attendance-busy-dark-8x4.png) · [课程表](evidence/schedule-light-6x8.png) · [多条公告](evidence/announcement-light-4x13.png) |
| Windows Slint 管理界面离屏 | [首页](evidence/15-connected-980x680.png) · [深色首页](evidence/15-connected-dark-720x460.png) · [倒计时设置](evidence/15-countdown-720x460.png)，此测试无宿主，图像位置显示占位图标 |
| 原生场景 248×140 缩略图 | [值日](evidence/thumb-duty.png) · [班级公告](evidence/thumb-announcement.png)，独立绘制测试，竖向卡片保留顶部内容 |
| Edge 演示班级 | [跨周多选与批量计次](evidence/duty-batch.png) |
