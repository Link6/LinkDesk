# LinkDesk 1.0 发布与验收记录

2026-12-13 · Windows x64

## 组成与构建

- 桌面端（现位于 `app/`）的 `v1.0.0` 对应桌面客户端、安装器和发布脚本。中间保存 `v0.2.2`、`v0.8.0` 两个开发节点。
- 相邻 `zdesk` 仓库的 `linkdesk-v1.0.0` 对应提交 `7e8105a170313e85a17475701b66b51a120a3b63`，基于 `v0.0.549` 修改 React 前端。普通网页不会主动启用桌面端集成。
- 协议进程使用官方 zDesk 0.0.549 Windows x64 网关，SHA-256 为 `471f41382734083f27a9ac1fb81fe5ed143b330ba796e5ad4688522a95ea24bf`。本机重编译的可执行文件在启动测试时消失，未确认原因。交付包没有使用该文件。
- Electron 的独立会话从 `resources/client` 加载自编译网页和 WASM。API、WebSocket 和视频服务来自同一会话的网关。客户端明确调用菜单、全屏、组合键、剪贴板和分辨率操作，原网关的重复控件在桌面模式关闭。
- 需要 Node.js 24、Bun、Electron 45.7.0 和 .NET Framework 4.x 编译器。按 zDesk 要求准备两个 WASM 模块。此工作区在 `zdesk/tmp` 已有工具。前端 WASM 未改动，使用 wasm-pack 的 web 目标及 release、no-pack、no-opt 参数重建。桌面端依赖由 bun.lock 固定。
- 用已安装的 Bun 在 `zdesk/frontend` 运行 `bun run tsc -b`、`bun test src`、`bun run biome check --line-ending=crlf .`、`bun run vite build`。在桌面端使用已解压的官方网关 `.cache/gateway-unpacked/PFiles64/zdesk/bin/zdesk.exe`。构建时也可传入网关完整路径。发布更新密钥的保管与操作见 [更新说明](../UPDATES.md)。私钥不在仓库或发布包内。
- 以下命令在 1.0 版的桌面端源码目录中执行。当前版本请参阅[构建说明](../BUILD.md)。执行集成测试前关闭相同测试配置的实例。安装程序的校验模式只在临时目录解压并检查文件，不创建快捷方式。

```powershell
node --test test/*.test.cjs
bun run smoke:home
bun run smoke
node build-win.cjs
bun run smoke:package
node test/verify-release.cjs
Start-Process -FilePath .\dist\LinkDesk-v1.0.0-Setup-x64.exe -ArgumentList '--verify' -WindowStyle Hidden -Wait -PassThru
```

## 已通过

| 项目 | 覆盖 |
| --- | --- |
| zDesk 前端 | 541 项测试，TypeScript 编译和 Biome 检查 |
| 桌面端 | 44 项测试，含设备偏好、快捷键、更新清单签名、重名和取消复制、唤醒包格式 |
| 首页模拟 | 普通与小尺寸窗口、会话列表、场景、备用地址、唤醒和更新按钮。外部操作均模拟 |
| Electron 集成 | 使用临时数据目录，在源码与发布资源上连接本机回环 VNC。验证窗口和页面全屏一致、退出后还原、键盘遮挡、鼠标坐标、快捷键、自定义键位、输入法合成草稿、剪贴板新内容与超时、迷你置顶、双会话隔离和关闭首页 |
| 安装包 | 解压校验模式退出码 0。安装包和 ZIP 的 SHA-256、更新清单签名、网关版本、发布目录与构建文件一致性通过检查 |

## 真机验收范围

- 模拟 Mac 键位只验证预期按键序列。需要在真实 Mac 的标准与高性能会话检查中英文选词、音频、全屏、Alt 与 Win 键、休眠恢复和分辨率切换。Windows 可能优先处理部分系统键。
- 真实 RDP、物理双屏、触控板、内网唤醒及跨机器共享目录没有在本次本地环境中验证。没有启动对外服务、连接用户设备或执行实际安装。
- 文件和图片通过共享目录交换，Mac 图片工具需要手动运行。自动画质根据本机绘制延迟调整动态分辨率，连接测试值是 TCP 建连耗时。已提供自动检查签名更新目录，尚无公网更新服务和 Windows 发布者证书。

## 发布物校验

桌面端标签 `v1.0.0` 指向 `cfae67e`。以下为交付包的 SHA-256，重建后的包会产生新的摘要。

| 文件 | SHA-256 |
| --- | --- |
| LinkDesk-v1.0.0-Setup-x64.exe | `df5f6a8802f6f86e51227cf68f66e6ca62fab67c7c9a7633877f88a0608c839b` |
| LinkDesk-v1.0.0-Windows-x64.zip | `e01d6e265da2010b13ebbc89ec9cf57d36adf7887f4a82180bcfdc3e80262519` |
