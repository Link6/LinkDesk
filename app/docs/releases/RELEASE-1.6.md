# LinkDesk v1.6.0 验收记录

2026-12-13 · 桌面端 `v1.6.0` · 引擎 `linkdesk-v1.6.0` · [从源码构建](../BUILD.md)

## 本次改动

- LinkDesk 主进程通过 Node-API 加载 `resources/native/linkdesk.node`。该库从修改后的 zDesk Rust、React 和 WebAssembly 源码编译。两端的应用包均已移除独立的 zDesk 网关和单独覆盖的网页资源。
- 每台设备使用独立的本机回环监听、会话和认证信息。连接参数通过内存交给 Rust，连接时不再生成临时密码配置或主密钥文件。只有勾选保存密码时，才会使用系统加密接口保存密码。运行中的程序仍需在内存中使用密码。
- 普通按键与已经换算的组合键分开处理。Windows 控制 Mac 的办公模式下，Ctrl+C 只发一组左 ⌘+C。Mac 控制 Windows 时，常用 ⌘ 组合由 zDesk 的转换器处理一次。Mac 控制 Mac 时保留 ⌘。

## 发布文件

| 文件 | SHA-256 |
| --- | --- |
| `LinkDesk-v1.6.0-Setup-x64.exe` | `c902ace1c106193894d96065b55a4363eb98e3804b4ebd391e65445caf7d8daa` |
| `LinkDesk-v1.6.0-Windows-x64.zip` | `dc651af2ee70294fd19afae3ff1009eb4730fb085cb4d1e41f74b7733c29f6da` |
| `LinkDesk-v1.6.0-macOS-arm64-preview.zip` | `ba4f0d3c7abae311d7e1c8653da2cc012856faac3b26c3fa022b7119dd6fbfed` |

## 实测结果

| 检查 | 结果 |
| --- | --- |
| Rust | 格式和 Clippy 检查通过。库测试 1,404 项、认证和协议集成测试 32 项通过。跳过 2 项耗时测试、真实钥匙串写入和 Docker VNC 测试 |
| zDesk 前端 | 544 项通过，TypeScript 和 Biome 检查通过 |
| LinkDesk | 86 项通过，Windows 跳过 1 项 POSIX 目录权限测试 |
| 进程内模块 | Node 和发布版 LinkDesk.exe 的 Node 模式均能在禁止调用子进程接口时启动两个会话。独立端口和凭据、前端 JS 逐字节比对、重复停止和独立退出均通过 |
| Windows 桌面端 | 使用本机模拟 VNC 与 Mac 键盘布局验证远端实际收到的键序、全屏、屏幕键盘、TCPing、多窗口、独立断开及退出后不产生临时会话目录。临时配置下的离线保存、加密重连、遗忘和清空密码均通过 |
| Windows 安装包 | 解压版内容、更新清单签名、SHA-256 和安装程序 `--verify` 均通过。本地无私钥打包模式也已生成安装程序和 ZIP |
| Mac 预览包 | 交叉编译 ARM64 库，核对 Node-API 入口、依赖和最低系统版本。校验应用包中的 6 个可执行文件、14 个框架链接和 642 个条目。在 Windows 上加载包内页面，模拟验证 ⌘、全屏、焦点和迷你窗口 |

## 验收边界

本次未替换已安装的客户端。请先退出旧版，再启动新版。旧版仍会沿用原有的网关启动方式。Windows 更新清单已签名，应用和安装程序没有 Windows 发布者签名。

Mac 预览包适用于 Apple 芯片和 macOS 13 以上系统，未做 Developer ID 签名和公证，系统可能阻止启动。尚未在真实 Mac 上验证应用启动、模块加载、系统钥匙串和远程会话。真实 RDP、Mac 高性能音视频和多显示器仍需对应设备验证。
