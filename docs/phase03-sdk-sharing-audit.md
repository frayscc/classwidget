# Phase 03：Vitrine 本地数据共享能力审计

**后续决定：用户已明确否决本地同步助手，并授权 Schedule 独立设置当前周、首周开始日期、末周周数及结束日期。实际实现采用独立原生设置与实例锚点，不部署助手、不增加进程或启动项。本文件保留最初共享需求的审计依据，不再表示待确认或待实现。**

审计日期：2026-12-10。审计对象：本地实际克隆的官方 Vitrine / SDK 源码，以及已验收的 School Calendar 和 Countdown 完整实现。

## 当前教学周的存储

School Calendar 从 `useSettings(defaults)` 读取 `currentWeek` 和 `totalWeeks`，目前只是手动周数，不保存「在哪一个自然周校准」的日期。因此仅凭已有数值无法在重启后推断应该已经递增几周。

Vitrine 原生面板将实例非默认设置保存到 `%APPDATA%/Vitrine/layout.json` 的 `instances[].settings`。默认 15 / 21 可能表现为 `{}`，不能把缺少 currentWeek 字段视为没有配置。

源码依据：

- `src/school-calendar/index.tsx`、`src/school-calendar/model.ts`、`src/school-calendar/settings.json`。
- `references/vitrine-sdk/src/hooks.ts` 的 `readSettings` / `useSettings`。
- `references/vitrine/crates/vitrine-app/src/panel.rs` 的 `apply_setting`。
- `references/vitrine/crates/vitrine-app/src/runtime.rs` 的 `settings_for`。

## 实例隔离与实际能力

- SDK `HostApi` 仅暴露当前实例 settings / storage、计时器、渲染、HTTP fetch、系统指标、外链和单行 prompt 等能力。
- `useStorage` 明确为 per widget instance；宿主 `storage_path(instance)` 写入 `storage/<instance-id>.json`，不是跨组件共享 KV。
- 没有读取其他实例设置、共享 KV、本地文件读写、监听共享文件或自定义设置 UI 的 SDK API。
- 权限清单仅支持 `system.<metric>` 与 `net:<host>`；HTTP fetch 也不提供本地文件通道。
- `prompt` 仅为单行文本对话框，不是自定义表单 / 大型课程表编辑器。

源码依据：SDK `src/host.ts`、`src/hooks.ts`；主程序 `runtime.rs` 的 `storage_path` 与 `Effect::StorageSet`；`vitrine-widgets/src/manifest.rs` 的 `Permission`；`vitrine-app/src/instance.rs` 的 `net_allowed`；`net.rs` 的 `perform`。

## 结论

在「原版 Vitrine、不修改核心、仅靠 Widget 包、没有额外进程」的组合限制下，无法直接实现 School Calendar 与 Schedule 的共享教学周。不能伪造 `useSharedStorage`、`readFile` 或跨实例 `useSettings` API，也不能用两份可编辑的当前周设置冒充同步。

## 已向用户提出的可行方案

增加轻量本地同步助手：不监听端口，不提供 HTTP / Web 服务，不接后端；从 School Calendar 原生配置建立唯一教学周锚点，持久化本地共享状态，向两组件分发只读教学周数据。Schedule 不提供当前教学周输入。以本地星期一日序号差递增，不计算 ISO 周，不引入学期开始日期。

需要额外部署常驻进程与登录启动项，因此已请求用户先确认该方案是否符合「本地版本、不开发后端」边界；确认前不实施相关部署，也不改动已验收组件。

调休采用用户最后补充的规则：可为未来任意日期明确指定「单周 / 双周 + 周一至周五」来源；未明确指定单双周时，才跟随该日期所属自然周。临时调课以节次为键做局部增删改，优先于其他日期规则。
