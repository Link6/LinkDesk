# LinkDesk v1.5.0 · Mac 主控端预览版验收记录

2026-12-13 · Apple Silicon · macOS 13 及以上 · Git 标签 `v1.5.0-mac-preview.1`

## 发布物

- `dist/LinkDesk-v1.5.0-macOS-arm64-preview.zip` 包含完整的 LinkDesk.app、使用说明及可选 Mac 图片交换工具。请直接在 Mac 上解压原始文件。
- SHA-256 为 `9fa92678223f988086e7b74bd36156b95563b9555aa8fdfc817ec7e66f46ab6b`。
- 使用 [Electron 45.7.0](https://github.com/electron/electron/releases/tag/v45.7.0) 的 Darwin arm64 运行时。构建时校验 npm 包中锁定的摘要。主程序的最低 macOS 版本取自其 Info.plist，网关的 Mach-O 最低版本为 11.0。
- 使用 [zDesk v0.0.549](https://github.com/andrewtheguy/zdesk/releases/tag/v0.0.549) 的 macOS arm64 安装包。只提取网关，核对安装包与二进制的 SHA-256。运行时重新校验网关，从应用内启动，使用本地回环地址。沿用定制前端 `linkdesk-v1.0.0`（7e8105a）。此版本没有修改 Rust 协议实现。
- 未使用 Apple Developer ID 进行签名或公证。macOS 可能阻止启动。没有向外部服务上传应用。详见 [Electron 签名与公证说明](https://www.electronjs.org/docs/latest/tutorial/code-signing)。

## 已完成验证

- 在 Windows 上跨平台打包。构建与独立复验均通过。压缩包含 650 个条目，核对了 6 个 arm64 Mach-O 程序的路径及执行位、14 条框架链接、图标、Info.plist、应用资源、定制前端与依赖。另用系统归档工具检查了文件权限和链接。
- 85 项 LinkDesk 单元测试中 84 项通过。仅限 POSIX 的文件权限测试在 Windows 上跳过。另有 35 项 zDesk 键位测试通过。
- 用 Windows Electron 加载开发目录及 Mac 发布包内的界面，模拟 Mac 输入和全屏事件，验证 ⌘S、⌘L、⌘F、会话切换、窗口收起与恢复、TCPing 和迷你布局。预览图使用合成数据和模拟系统按钮。
- 通过 Windows 首页、回环 VNC、模拟 Mac 远端、多会话、离线保存、密码加密、复用和删除测试。Mac 钥匙串分支使用临时模拟数据验证。没有读取用户凭据或访问真实远端。

## 真机待验收

尚未在 Apple 芯片 Mac 运行该应用。首次启动时的系统许可、原生窗口与菜单、钥匙串授权、网关启动与回收、局域网发现、RDP、Mac 高性能会话、真实触控板和多显示器需要真机验证。使用说明见 [MAC.md](../MAC.md)。

## 构建与复测

要求安装项目依赖、Node.js、Python 3、curl，以及相邻的定制 zDesk 前端构建目录 `../zdesk/frontend/dist`。首次构建需要下载校验过的 macOS 运行时及网关。已有缓存位于 `.cache/mac/arm64`。

```sh
node build-mac.cjs
node build-mac.cjs --verify
node --test test/*.test.cjs
```

在 Windows 上使用本项目 Electron 模拟 Mac 界面。

```powershell
.\node_modules\electron\dist\electron.exe test/mac-ui-smoke.cjs --package
```

Windows 安装版及便携版仍为 1.4.0，未被本次构建替换。
