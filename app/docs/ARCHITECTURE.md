# LinkDesk 桌面架构

桌面应用位于仓库根目录的 `app/` 下。本节的应用源码路径均相对于 `app/`。

## 一次连接经过哪些模块

1. 首页的 `useDeviceEditor` 处理用户输入，`deviceValidation.ts` 和 `deviceDraft.ts` 校验并生成请求。React 只保存密码框是否有内容，密码在提交时从原生输入框读取。
2. `electron/preload/home.cjs` 提供首页可调用的接口。`electron/main/ipc/register.cjs` 识别来源窗口并分派请求。
3. `application/session-manager.cjs` 以设备 ID 管理进行中的操作、活动会话和待停止的引擎。重复打开已有会话会聚焦对应窗口。仅保存设备时执行 `device-service.cjs` 的离线保存流程，跳过连接准备。
4. `application/connection-service.cjs` 选择主地址或备用地址、准备本次连接并调用 Node-API。每个设备拥有一个网关、一个浏览器分区和一个文件传输会话。
5. `windows/window-manager.cjs` 创建主窗口和可选的第二显示器。第二屏与主窗口属于同一设备。关闭第二屏保留会话，关闭主窗口会释放整个会话。
6. 内嵌页面经本机 WebSocket 接收图像和音频。Rust 模块、网关和协议实现位于 `zdesk/`。Electron IPC 负责窗口控制、设备操作和状态通知。

## 状态与存储

- Rust 网关句柄提供异步结束通知。引擎自行结束、加载失败及用户关闭都由会话管理器统一回收。退出应用时等待未完成的连接准备、状态写入和引擎关闭。
- zDesk 页面根据远程会话状态、模式和画面尺寸计算连接阶段。工具栏接收阶段后独立判断是否允许输入。输入区域暂时消失只会暂停交互。只有当前主窗口能更新连接记录。
- 未收藏、未手动保存的设备通常保留最近 20 条。仍在使用的旧设备保留到关闭时再检查上限。设备偏好由串行写入的设备存储管理，密码存储独立维护。
- Node-API 与 Electron 主进程共用进程。独立会话可以分别停止，原生进程级崩溃仍可能中断整款应用。如需要进程级故障隔离，可从 `connection-service` 的引擎创建接口接入独立宿主。变更时应验证启动时间、内存、宿主异常退出以及其他会话是否仍能工作。

## 修改跨端接口

- `contracts/` 声明设备、偏好、会话和首页 IPC 类型。首页脚本用 JSDoc 检查公开 API。桌面端 TypeScript 代码启用严格检查，正在迁移的 JavaScript 模块用 `// @ts-check` 逐步检查。
- `zdesk/frontend/src/desktopContract.ts` 定义 Viewer 的版本、事件、命令参数、响应和状态。`contracts/viewer.ts` 重新导出同一份定义，使 zDesk 可以独立编译。
- `electron/preload/viewer/bridge.ts` 处理就绪握手、命令编号、超时、响应和监听清理。引擎端 `linkDesk.ts` 解析命令，`useLinkDesk.ts` 执行并报告结果。改变不兼容的接口时更新协议版本并重新构建原生模块。
- `data-linkdesk` 标识桌面宿主使用的五个节点。screen、surface、picture 用于布局，input 用于焦点和输入，menu 用于避免菜单展开时收起工具栏。页面样式由引擎维护。宿主侧的布局、键盘和窗口交互分别位于 `layout.js`、`focus.js` 和 `controller.js`。
- 新增 Electron 主进程运行时模块时，同步更新 `scripts/release-files.cjs`。仓库根目录的 GitHub Actions 流程检查两种平台的构建，原有 zDesk 工作流留在子目录，保留引擎独立发布所需的配置。

## 验证

先完成[构建说明](BUILD.md)中的依赖安装和原生模块构建。以下命令从仓库根目录执行。

```sh
(cd zdesk/frontend && bun x --no-install biome check . && bun test src)
cd app
bun run typecheck
bun run build:ui
bun run test
bun run smoke:embedded
bun run smoke:sessions
bun run smoke:home
bun run smoke:files
bun run smoke:mac-ui
```

`smoke:embedded` 检查原生模块与网关的独立性。若使用已有前端构建目录，通过 `node test/smoke/embedded-smoke.cjs --compare` 逐字节核对嵌入的主脚本。`smoke:sessions` 使用两个本机 VNC 模拟设备、真实的主进程与内嵌页面。它检查多会话、输入区域移除、独立关闭与返回首页。

`smoke:save` 和 `smoke:password` 使用临时配置、随机测试值及系统加密服务。完整的 `smoke:package --local` 使用 Windows 的原生窗口控件，需要先在 Windows x64 上生成本地包。模拟设备测试无法覆盖真实 Mac 高性能屏幕共享和 Windows RDP 的显示、音频或网络表现。
