# LinkDesk 桌面架构

桌面应用位于仓库根目录的 `app/` 下。下文中 `application/`、`connection/`、`ipc/`、`files/` 和 `windows/` 相对于 `app/electron/main/`。`contracts/` 和 `zdesk/` 位于仓库根目录。参见[第二、三阶段验收记录](MAINTENANCE.md)。

## React 与宿主的边界

- 首页由 `frontend/src/home.jsx` 取得 `window.desktop` 并传入 `<Home api={api} />`。组件通过 `useDesktop()` 访问当前实例，订阅和清理由 `useHomeState` 管理。首页和文件窗口使用稳定的接口对象。切换接口时，`useHostKey` 让表单和订阅一起重新挂载，旧输入和迟到的快照不会进入新的界面。
- 文件窗口由 `frontend/src/file-dialog.jsx` 注入 `FileDialogApi`，并负责向宿主报告就绪。表单组件通过本地 ref 访问控件。
- 远程窗口由 `frontend/src/viewer/mountViewer.js` 装配组件。React 处理工具栏和面板事件，`ViewerApi` 提供窗口、传输、偏好和会话操作。`controller.js` 适配 Electron IPC 和引擎事件，`focus.js` 处理原生输入，`layout.js` 通过 `measure()` 取得尺寸和显示状态。修改按钮结构无需同步修改 preload 的选择器。
- 修改剪贴板模式时，主进程先保存偏好并通知该会话的各个窗口。每个窗口向引擎发送一次变更，确认后再更新控件。保存失败会保留原模式。窗口卸载、连接中断或模式变化都会作废尚未完成的文字传送。引擎仍可通过状态更新校正确认超时后的显示。
- `shared/device-options.cjs` 提供桌面端和预览共用的偏好、场景和设备选项计算。`frontend/preview/` 使用同一组入口组件和模拟接口，详见[单独开发 React 界面](BUILD.md#单独开发-react-界面)。`bun run test:ui` 检查独立挂载、交互、卸载及预览依赖。桌面构建和发布使用独立的生产入口。

## 一次连接经过哪些模块

1. 首页的 `useDeviceEditor` 处理用户输入，`deviceValidation.ts` 校验输入，`deviceDraft.ts` 中的 `planSubmission` 决定保存、连接或先请求确认。React 只保存密码框是否有内容，密码在提交时从原生输入框读取。
2. `electron/preload/home.cjs` 提供首页可调用的接口。`ipc/register.ts` 根据通道验证窗口、主框架和页面来源，再由 `ipc/requests.ts` 校验参数。`ipc/values.ts` 将可省略名称和 VNC 账号的传输数据转换成完整设备请求。`ipc/replies.ts` 校验返回值及首页设备快照。文件弹窗在自己的 `web.ipc` 上校验请求和回复，关闭时注销处理程序。
3. `application/device-operations.ts` 以设备 ID 互斥执行连接、离线保存和删除。连接与保存还要检查主机、端口、模式和账号，防止手动输入和附近设备同时操作同一目标。不同设备可以并行处理。`application/session-manager.ts` 管理活动会话和正在停止的引擎。重复打开已有会话会聚焦对应窗口。仅保存设备时执行 `application/device-service.ts` 的离线保存流程，跳过连接准备。
4. `application/connection-service.ts` 选择主地址或备用地址。`connection/endpoint.ts` 校验设备字段。`connection/engine.ts` 在读取已保存的密码前加载并校验模块，通过 `connection/gateway.cjs` 启动原生网关。启动期间收到取消请求时，适配器等待迟到的网关关停。每个设备拥有一个网关、一个浏览器分区和一个文件传输会话。
5. `windows/window-manager.cjs` 创建主窗口和可选的第二显示器。第二屏与主窗口属于同一设备。关闭第二屏保留会话，关闭主窗口会释放整个会话。
6. 内嵌页面经本机 WebSocket 接收图像和音频。Rust 模块、网关和协议实现位于 `zdesk/`。Electron IPC 负责窗口控制、设备操作和状态通知。

## 引擎模块

| 修改范围 | 从这里开始 |
| --- | --- |
| 平台行为和原生模块 | `connection/runtime.cjs` 定义平台能力、目标架构及模块校验。菜单、原生全屏、Windows 组合键辅助程序和本地更新共用同一组平台判断 |
| 会话生命周期与显示 | `zdesk/src/session/engine.rs` 启停引擎并跟踪工作线程，`session/frames.rs` 分发画面。旧引擎的超时回调只清理对应的显示等待 |
| RDP | `zdesk/src/rdp.rs` 处理连接与桌面事件。`rdp_client/session.rs` 中的 `SessionThread` 管理独立网络线程 |
| VNC 输入与消息 | `zdesk/src/vnc.rs` 负责事件调度和读写任务。`vnc/display_input.rs` 分配主副屏输入、转换坐标并处理手势，`vnc/clipboard.rs` 读取剪贴板并恢复 Apple 画面轮询，`vnc/wlshare_media.rs` 处理音频和采集设备消息 |
| VNC 画面与 Apple 媒体 | `zdesk/src/vnc/framebuffer.rs` 管理刷新和重绘，`vnc/rectangle.rs` 处理矩形，`vnc_apple_media/video.rs` 及子模块处理视频重组、转发和编码参数 |
| 内嵌连接 | `zdesk/frontend/src/sessionClaim.ts` 处理会话申请和注销。`desktopConnection.ts` 管理会话与显示连接，`reconnectTimer.ts` 负责退避，`displayTab.ts` 管理副屏标签页身份 |
| 内嵌画面与交互 | `zdesk/frontend/src/useRemoteDesktop.ts` 绑定 React 状态、协议消息和绘制回调。采集、剪贴板、显示确认、输入和画布分别在 `captureDevice.ts`、`desktopClipboard.ts`、`displayPresentation.ts`、`remoteInput.ts` 和 `desktopSurface.ts` |
| 文件传输 | `files/transfer.ts` 维护会话状态和传输任务，`files/file-dialog.cjs` 维护独立的本地选择窗口 |

## 会话关闭和重新连接

- 设备 ID 标识长期保存的记录，每次连接都有独立的会话对象。窗口管理器按会话对象查找主副窗口。窗口回调和异步写入处理完毕时，只有当前会话能改变远程窗口的状态。
- `windows/types.ts` 的 `WindowEntry` 由会话和窗口管理器、IPC 处理程序共用。窗口创建期间会话处于 `Prepared` 状态，登记主窗口后才成为 `LiveSession`。主窗口调用一次 `engine.takeCookie()`，副屏复用同一浏览器分区。
- 主窗口关闭、页面加载失败和网关自行结束共用一次回收流程。会话立即从活动列表移除。再次连接同一设备前，等待旧网关停止、已开始的偏好和连接记录写入完成，并检查历史上限。如果停止失败，已排队的重开请求会收到错误，用户仍可手动重试。
- 网关已结束时，用户仍可以在关闭确认中保留本地草稿或让已开始的文件操作完成。草稿只留在原窗口，旧窗口无法发送文字、开始新传输或覆盖新会话的传输目标。最后一个保留窗口关闭且没有活动会话时返回首页。
- 主窗口正常关闭时统一确认两个窗口的未完成操作。若主画面进程崩溃，仍在运行的副屏可独立确认关闭。此时会话按原流程释放。崩溃进程自身的草稿无法恢复。
- 每个窗口的连接管理器只保留一次进行中的会话申请或一次重试计时。主动重试、接管、释放副屏或卸载时，先取消旧请求并解除旧连接的归属，再关闭连接。副屏只使用自己的标签页身份。有效控制消息到达后才重置重试间隔。
- 主屏显示连接意外断开时，会话连接一同关闭，随后一起恢复。收到接管关闭码时以会话连接的通知为准。副屏先等到首条消息确认可用，遇到占用或接管时等待用户决定。只有自动重连允许保留正在工作的采集通道。
- 会话管理器通过 `watch` 通道通知正在握手的 RDP 或 VNC 连接取消。握手期间不消费输入队列，活动连接仍按队列顺序释放按键。关闭 wlshare 副屏也会单独中断它的握手。
- 注销后，引擎主线程、画面转发任务、RDP 网络线程和 wlshare 副屏线程共用 5 秒关停期限。RDP 在本地等待子线程 3 秒后可交还控制权，子线程仍持有退出信号，直到自身运行时退出。超过网关期限时，原生结束通知会上报失败。`SessionIo` 在离开 VNC 活动循环时取消读写任务，覆盖提前返回和取消路径。

## 状态与存储

- zDesk 页面根据传输状态、模式和画面尺寸计算连接阶段。重试期间保留原会话。控制连接已恢复而画面尺寸尚未到达时显示连接中。暂时缺少输入区域只会暂停交互。只有当前主窗口可以上报状态，返回选择页或进入终止状态才会重置本次连接记录标记并请求关闭第二屏。
- 退出确认通过后，停止接受新操作并取消连接探测及窗口加载。退出流程等待已接收的完整操作，包括删除设备时先清除密码、再写入设备列表的两个步骤。文件传输取消后最多等待 5 秒清理。所有会话回收后再等待设备和密码存储队列清空。重复退出共用同一次清理。
- 未收藏、未手动保存的设备通常保留最近 20 条。仍在使用的旧设备保留到关闭时再检查上限。设备偏好由串行写入的设备存储管理，密码存储独立维护。
- 新入口匹配同一连接目标时沿用已有记录的 ID，保留该记录的名称、备用地址和偏好。主机名忽略大小写，不解析 DNS 别名。旧版已存在的多条记录保留各自配置。读取保存的密码仍需请求中的原始 ID 和登录信息都匹配。
- 偏好按全局、所选场景、设备显式设置、当前会话临时设置的顺序合并。编辑器通过共享的 `deviceOptions` 回填设置。用户明确选中与场景默认值相同的选项时，`aliasDefaults` 让它在别名连接中只覆盖本次会话。查看器显式修改某项后，写入成功才解除对应的临时覆盖。同一设备的编辑器提交空选项对象会清空覆盖，省略选项会保留已有值。
- 本地诊断位于 Electron 用户数据目录的 `logs/events.jsonl`。每条只含时间、已知来源和错误码。单文件默认 256 KiB，保留一个轮转文件。队列最多等待 128 条，满时丢弃新事件，写入失败不会阻塞业务。正常退出时等待已入队写入。
- Node-API 与 Electron 主进程共用进程。原生进程级崩溃仍可能中断全部会话。见[进程隔离评估](ENGINE-ISOLATION.md)中的实测数据与复评条件。

## 修改跨端接口

- `contracts/channels.ts` 将预加载层的通道映射到各窗口 API。新增请求时同步补齐主进程处理程序、参数校验、返回值校验及类型测试。`contracts/ipc.ts` 定义错误码、首页快照、测量数据和调用类型。`file-dialog.ts` 与 `viewer-ui.ts` 分别定义文件窗口和远程工具栏的宿主接口。
- `shared/failure.cjs` 维护错误码白名单。业务层通过 `operationError` 保留错误类型及用户提示。无效请求返回 `INVALID_REQUEST`，无效回复返回 `INVALID_RESPONSE`。首页调用方可读取 `error.code`，展示文字仍来自 `error.message`。
- 主进程的 TypeScript 和 CommonJS 使用严格检查。新增 CommonJS 文件需在文件开头声明 `// @ts-check`。`test/unit/main-types.test.cjs` 比对文件清单和 TypeScript 配置。独立前端 JS 和 JSX 的 `checkJs` 仍允许隐式 any 和非严格空值检查。
- `zdesk/frontend/src/desktopContract.ts` 定义 Viewer 的版本、事件、命令参数、响应和状态。`contracts/viewer.ts` 重新导出同一份定义，使 zDesk 可以独立编译。
- `electron/preload/viewer/bridge.ts` 处理就绪握手、命令编号、超时、响应和监听清理。引擎端 `linkDesk.ts` 解析命令，`useLinkDesk.ts` 执行并报告结果。改变不兼容的接口时更新协议版本并重新构建原生模块。
- `data-linkdesk` 标识桌面宿主使用的五个节点。screen、surface、picture 用于布局，画面尺寸按 CSS 计算值读取，input 用于焦点和输入，menu 用于避免菜单展开时收起工具栏。页面样式由引擎维护。宿主侧的布局、键盘和窗口交互分别位于 `layout.js`、`focus.js` 和 `controller.js`。
- 主进程直接加载可擦除类型的 `.ts` 文件，类型依赖使用 `import type`。新增运行时模块时同步更新 `scripts/release-files.cjs`。`test/unit/release-layout.test.cjs` 检查两种平台的本地依赖。构建和发布以根目录的 `.github/workflows/linkdesk.yml` 为准。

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
bun run smoke:stability
bun run smoke:home
bun run smoke:files
bun run smoke:mac-ui
```

`smoke:embedded` 检查原生模块与网关的独立性。若使用已有前端构建目录，通过 `node test/smoke/embedded-smoke.cjs --compare` 逐字节核对嵌入的主脚本。`smoke:sessions` 使用两个本机 VNC 模拟设备、真实的主进程与内嵌页面。它检查跨入口重复连接、输入区域移除、快速重开、第二屏窗口归属、网关结束及主画面进程崩溃时的草稿保护、返回首页以及删除设备期间连续退出后的磁盘记录。

`smoke:stability` 在本地分别中断网关连接和远端 VNC 连接，并让另一会话持续接收输入。按轮数或时长运行的方法见[双会话断线与恢复](BUILD.md#双会话断线与恢复)。

在 Mac 上生成本地包后，再运行 `bun run smoke:sessions --package --local` 和 `bun run smoke:mac-ui --package --local`。前者将 ZIP 里的应用和原生模块解压到仓库外运行，后者检查打包界面的 ⌘ 快捷键、全屏和小窗。

`smoke:save` 和 `smoke:password` 使用临时配置、随机测试值及系统加密服务。完整的 `smoke:package --local` 使用 Windows 的原生窗口控件，需要先在 Windows x64 上生成本地包。模拟设备测试无法覆盖真实 Mac 高性能屏幕共享和 Windows RDP 的显示、音频或网络表现。
