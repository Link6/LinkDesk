# LinkDesk

[下载最新版本](https://github.com/Link6/LinkDesk/releases/latest) · [构建与发布记录](https://github.com/Link6/LinkDesk/actions/workflows/linkdesk.yml)

Windows x64 提供安装程序和便携 ZIP，Apple 芯片 Mac 提供 ARM64 预览版 DMG 和 ZIP。每个下载文件附带同名的 `.sha256` 校验文件。

从 v1.8.1 开始，LinkDesk 默认在启动时及每 6 小时检查 GitHub 正式版。可在「连接设置」中关闭自动检查、手动检查或确认安装。旧版用户请先手动安装一次，详见[更新说明](app/docs/UPDATES.md)。

LinkDesk 是基于 zDesk 核心的远程桌面客户端。桌面端使用 Electron 和 React，Rust 核心通过 Node-API 加载。应用代码位于 `app/`，协议引擎位于 `zdesk/`，共享类型位于 `contracts/`。构建时请保持这三个目录同级。模块职责与测试范围见[架构说明](app/docs/ARCHITECTURE.md)。

使用 Windows 控制 Mac 时，可通过屏幕共享连接在资源管理器和访达之间[双向拖放文件或文件夹](app/README.md#windows-与访达双向拖放)，无需另开 SFTP。

## 启动桌面端

首次运行请按照[构建说明](app/docs/BUILD.md)安装依赖并编译原生模块。已完成构建后，从仓库根目录运行

```sh
cd app
bun run start
```

在安装好项目依赖的 Apple 芯片 Mac 上，也可以直接从仓库根目录运行

```sh
cd app
./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .
```

## 单独开发 React 界面

在 `app/` 安装依赖后，运行 `bun run dev:ui`，即可在浏览器预览首页、发送文件窗口和模拟会话工具栏。运行 `bun run test:ui` 检查界面交互。这些操作无需启动 Electron 或编译 Rust。只安装前端依赖的方法见[构建说明](app/docs/BUILD.md#单独开发-react-界面)。

## 修改代码

| 需要修改的内容 | 源码位置 |
| --- | --- |
| 首页、文件发送窗口 | [app/frontend/src/pages](app/frontend/src/pages) |
| 设备编辑、会话、设置和帮助 | [app/frontend/src/features](app/frontend/src/features) |
| 共用组件、交互逻辑和首页宿主接口 | [components](app/frontend/src/components)、[hooks](app/frontend/src/hooks)、[services](app/frontend/src/services) |
| 远程窗口的工具栏、键盘和输入面板 | [app/frontend/src/viewer](app/frontend/src/viewer) |
| 样式和图标 | [styles](app/frontend/styles)、[assets](app/frontend/assets) |
| 会话、设备和连接流程 | [application](app/electron/main/application) |
| 远程窗口和 IPC 注册 | [windows](app/electron/main/windows)、[ipc](app/electron/main/ipc) |
| 共享类型和远程窗口协议 | [contracts](contracts)、[desktopContract.ts](zdesk/frontend/src/desktopContract.ts) |
| 连接、传输、存储与更新 | [app/electron/main](app/electron/main) |
| Electron 与页面之间的通信 | [app/electron/preload](app/electron/preload) |
| 主进程与界面共用的键位规则 | [app/shared/input](app/shared/input) |
| 开发构建与平台打包 | [app/scripts](app/scripts) |
| 单元测试、窗口测试和本地模拟设备 | [app/test](app/test) |
| Rust 协议引擎和 Node-API 绑定 | [zdesk/src](zdesk/src)、[linkdesk-node](zdesk/crates/linkdesk-node) |
| 嵌入核心的远程画面渲染与解码 | [zdesk/frontend](zdesk/frontend) |

修改 `app/frontend/` 后，重启开发版即可重新打包页面。修改 `zdesk/frontend/` 或 Rust 核心后，在 `app/` 运行 `bun run build:native` 并重启。构建生成的 `app/frontend/dist/` 和 `app/dist/` 分别存放界面脚本与发布包。

## 常用检查

在 `app/` 执行以下命令。窗口测试使用本地模拟数据。

```sh
bun run typecheck
bun run build:ui
bun run test
bun run smoke:home
bun run smoke:mac-ui
bun run smoke:files
# 以下两项需要先构建原生模块
bun run smoke:embedded
bun run smoke:sessions
```

更多信息见[桌面端使用说明](app/README.md)、[Mac 使用说明](app/docs/MAC.md)和[版本记录](app/docs/CHANGELOG.md)。

## 许可证

LinkDesk 采用 [MIT 许可证](LICENSE)。项目包含 [zDesk](https://github.com/andrewtheguy/zdesk) 的代码，保留其[原始 MIT 版权声明](zdesk/LICENSE)。第三方依赖遵循各自的许可证。
