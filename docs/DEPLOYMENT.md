# 部署入口

本轮使用 [Phase 17 单容器安装与恢复](phase17/README.md) 及 [Compose](../deploy/single/docker-compose.yml)。以一份 .env 配置单校信息和一次性初始化码，数据仅写入 ./data。

## 旧方案存档

旧三容器试运行参考 [Phase 16 J1900 与 NPM 手册](phase16/README.md)。下述独立 Caddy TLS 方案保留为历史参考，不能与本次 NPM 网络方案混用。

此前通过独立 GitHub Actions 构建分支推送 Docker Hub 试运行镜像。J1900 上已有的 Registry 仅供旧方案回退，应用 Compose 包含 Studio/Caddy、NestJS 和 PostgreSQL。正式环境的访问、推送、迁移和上线均须另行授权。校内域名统一提供 HTTPS 和 WSS。

## 本地可重复验证

在集成仓库根目录用 PowerShell 7 执行。第一条只预览两份镜像的构建计划。第二条需本机 Docker Desktop Linux 引擎、Git Bash、server 依赖及手册所列镜像。它为本次测试创建临时 Registry 和独立 Compose 项目，检查推送、静态资源、HTTPS/WSS、教学日历、课表、命名版本、倒计时、通知专属应用回执与手动确认、考勤启用与全天请假去重、备份、新库恢复及同版升级。使用虚构数据，结束后移除测试容器及卷。临时文件在 .local，含测试专用凭据，不要外发。

```powershell
./docker/build-and-push-lan.ps1 -Registry 127.0.0.1:50123 -Plan
./deploy/test-isolated.ps1 -PushToLoopback
```

[操作手册](../deploy/README.md) 维护实际参数、镜像摘要、初始化、备份与失败处理。仅构建镜像不会更新运行中的服务。不要把回环验证摘要当作生产发布版本。

在部署副本中准备好参数后，可执行 python3 preflight.py 仅检查本机 Compose 渲染结果、镜像摘要、域名、端口、密码文件和 TLS 配对。详见[只读预检](../deploy/README.md)。现场执行仍需授权。

## 待现场确认

- 核实 J1900 资源、CPU 指令、现有代理和端口、内网 DNS、证书信任、允许网段与镜像仓库协议。
- 数据库不直接暴露到校园网。备份放另一台设备，验证可恢复。约定学校审计留存和密钥轮换。
- 部署后用测试班验证真实教室的配对、断网恢复、回执、撤销和延迟。跨版本回退须确认迁移兼容性。生产操作不能依据旧测试脚本自动执行。
