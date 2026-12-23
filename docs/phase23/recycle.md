# 快捷方式的回收站

在「快捷方式」中添加系统项目「回收站」，从资源管理器拖入普通文件即可。单击图标仍打开 Windows 回收站。已设置本机管理员密码时，锁定管理界面后也能拖入。编辑布局时停用拖放，系统桌面图标优先。

对话框显示文件数量和前四个路径，默认选中「取消」。只有点「移入回收站」才提交。关闭、按 Esc、取消或对话框创建失败均不提交。可从 Windows 回收站还原已回收文件。

## 限制

- 只处理本机固定磁盘上的普通文件，一次最多 256 个。文件夹、网络路径、重解析点、程序安装目录、ClassWidget 数据目录以及回收站内的文件均不接受。USB 移动盘不支持此操作。
- 只接受允许复制和移动的文件拖放源。给来源进程返回复制效果，避免来源在确认前自行删除文件。普通文件夹仍沿用原有复制或移动提示。
- 从加密配置识别系统槽位。命名为「回收站」的普通文件夹仍是文件夹。确认后重新核对组件、槽位、源文件路径、时间、大小和磁盘文件标识。逐个提交，批量中途遇到变化或占用时会显示完成数量，已回收文件可手动还原。
- 后台 STA 线程通过 Windows [IFileOperation 的操作标志](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifileoperation-setoperationflags)要求回收。[PreDeleteItem](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifileoperationprogresssink-predeleteitem) 若未收到回收标记或复核失败就拒绝操作。程序不调用永久删除作为后备路径。

## 复核步骤

在 desktop 目录运行 `cargo test -p vitrine-app runtime::shortcut_drop`。自动测试覆盖按键选择、回收标志、同名替换、受保护槽位变化和原文件夹路径。隔离编译探针使用 Windows Shell 项直接调用回调，已验证无回收标记和文件被替换时返回 E_ABORT，未对实际文件执行回收。

实际桌面需在独立测试电脑上用临时测试文件核对以下操作。

1. 锁定管理页，拖入单个文件，按 Esc、取消、关闭，分别核对文件仍在原处。
2. 拖入两份临时文件，确认后从 Windows 回收站检查原位置并还原，核对内容。
3. 弹窗期间替换同名文件或移除快捷方式，确认后核对新文件仍在原处。
4. 在已禁用回收站的测试磁盘、移动盘、网络目录和只读来源核对拒绝行为。不要更改正式教室的回收站策略。
