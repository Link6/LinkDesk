# LinkDesk 1.8.3 源码构建

从仓库根目录构建时保留同级的 `app/`、`contracts/` 和 `zdesk/`。同一次提交的桌面端与内嵌页面配套使用。

| 目录 | 入口和用途 |
| --- | --- |
| `contracts` | 设备、会话、设置、首页 IPC 和远程窗口的 TypeScript 接口 |
| `zdesk` | `src/desktop.rs` 实现独立会话，`crates/linkdesk-node` 导出 Node-API，`frontend/src/keyRoute.ts` 分配按键转换路径 |
| `app` | `scripts/build-native.cjs` 调用 Cargo，`electron/main/connection/runtime.cjs` 校验并加载模块，`electron/main/connection/engine.ts` 管理启动和取消，`gateway.cjs` 封装原生句柄，`shared/input/shortcuts.js` 处理桌面端快捷键 |

## 单独开发 React 界面

仅修改桌面界面时，保留仓库目录结构并安装 Node.js 24 和 Bun。在仓库根目录执行

```sh
cd app
bun install --filter @linkdesk/frontend --frozen-lockfile --ignore-scripts
cd frontend
bun run typecheck
bun run test
bun run build
bun run dev
```

预览服务在本机回环地址上运行，终端会列出首页、文件发送窗口和远程窗口三个地址。默认模拟 Windows，在地址末尾加 `?platform=darwin` 可查看 Mac 布局和快捷键。修改源码后刷新页面，按 Ctrl+C 停止服务。

预览复用正式 React 组件，使用内存数据模拟设备、会话、剪贴板和文件操作。刷新后重置，连接操作进入模拟会话。请使用示例数据。预览不提供真实远程画面、原生窗口或系统键接管。

`frontend` 下的 `bun run build` 生成供桌面程序加载的首页与文件窗口脚本。预览脚本只在内存中构建。完整安装后还可以在 `app/` 运行 `bun run dev:ui` 和 `bun run test:ui`。切回桌面开发时，在 `app/` 按下节安装完整依赖和 Electron。

## 首次构建

本次使用 Node.js 24.24.0、Bun 1.4.5、Rust 1.100.1 和 Electron 45.7.0。需要 Git、rustup 和平台编译工具。Windows x64 使用 MSVC、Windows SDK、.NET Framework 4.x 的 csc.exe 和 tar.exe。Mac 使用 Apple 芯片、Xcode 命令行工具和 Python 3。首次下载前端依赖、Rust 依赖和音频库需要联网。

从源码解压目录运行以下命令。使用 rustup 默认的稳定版工具链，保留两个 Wasm 工程各自固定的工具链配置。首次构建会安装对应的组件。

```sh
rustup target add wasm32-unknown-unknown --toolchain stable
rustup toolchain install nightly-2026-10-31 --profile minimal --component rust-src
cd zdesk/frontend
bun install --frozen-lockfile
cd ../../app
bun install --frozen-lockfile --ignore-scripts
node node_modules/electron/install.js
bun run typecheck
node scripts/build-native.cjs
node test/smoke/embedded-smoke.cjs
bun run smoke:sessions
bun run start
```

`node scripts/build-native.cjs` 仅编译 `linkdesk-node` 及其依赖。默认由 zDesk 的 `build.rs` 调用前端构建，并把 React 和 WebAssembly 静态资源编入库。主程序在开发时从 `.cache/native/<目标平台>/` 加载，打包后从 `resources/native/` 加载。版本、平台或文件摘要错误时停止启动该会话。不会从其他目录寻找 zDesk 可执行文件。

## 打包和测试

桌面端的 React 页面在 `frontend/src/pages/`，远程窗口的工具栏、面板和键盘在 `frontend/src/viewer/`。开发启动和打包时，`scripts/build-ui.cjs` 用 esbuild 生成本地脚本。修改这些文件无需重编 Rust。修改 `zdesk/frontend/` 中的远程画面渲染代码仍需重建原生模块。

在 `app` 中执行 `bun run typecheck`，会使用本工作区的 TypeScript 检查共享契约、隔离脚本、业务模块和 React 界面。运行 `bun run build:ui` 同时构建本地页面和 Viewer 预加载脚本。运行 `bun run smoke:home`、`bun run smoke:mac-ui` 和 `bun run smoke:files` 可用本地模拟数据检查首页、远程窗口和文件发送弹窗。这些测试无需原生模块或远端设备。

以下命令在 `app` 下执行。打包命令会自动编译模块。

- Windows 开发者运行 `node scripts/build-win.cjs --local`。安装程序、解压版、ZIP 和校验文件写入 `dist/local/`。此模式无需更新签名私钥，也不生成更新清单。
- Windows 发布者配置与公钥配对的签名密钥后，运行 `node scripts/build-win.cjs` 和 `node test/smoke/verify-release.cjs`。输出在 `dist/`，详见 [本地更新](UPDATES.md)。
- Mac ARM64 运行 `node scripts/build-mac.cjs` 和 `node scripts/build-mac.cjs --verify`。在两条命令末尾都加 `--local` 可将测试包保存在 `dist/local/`，原有发布包保持不变。若从 Windows 交叉编译，另见 [本次交叉构建记录](BUILD-MAC.md)。在 macOS 上，脚本从内到外对框架、辅助程序和应用执行临时签名，并严格校验签名。Windows 交叉构建仅生成未签名的测试包。
- 在 macOS 的 Python 3 虚拟环境中运行 `python3 -m pip install dmgbuild==1.6.5 ds-store==1.3.1 mac-alias==2.2.2`，再运行 `bash scripts/build-mac-dmg.sh dist/LinkDesk-v1.8.3-macOS-arm64-preview.zip`（使用实际版本的 ZIP 路径），由已验证的 ZIP 制作 DMG，并在同一目录生成 SHA-256 校验文件。脚本校验访达布局，从镜像复制应用，推出镜像后用独立配置检查首页显示和退出。需要可用的图形会话和 Xcode 命令行工具。
- 通用回归使用 `bun run test`、`bun run smoke:sessions`、`bun run smoke:save` 和 `bun run smoke:password`。后两项使用系统加密服务和临时测试记录。
- 在 Mac 测试本地 ZIP 时运行 `bun run smoke:sessions --package --local`，检查包内主进程、预加载脚本和原生网关。另用 `bun run smoke:mac-ui --package --local` 检查 ⌘S、全屏及窗口布局。
- Windows 专用的 `bun run smoke` 依赖 Ctrl+S、原生标题栏覆盖区和 Windows 组合键。打包验证使用 `node test/smoke/embedded-smoke.cjs --package --local --compare` 和 `bun run smoke:package --local`。验证正式发布目录时去掉 `--local`。

### 双会话断线与恢复

在 `app/` 中构建原生模块后运行 `bun run smoke:stability`。默认执行 3 轮。每轮先中断第一个窗口到本地网关的连接，检查自动重连并确认 VNC 连接次数未增加。再让第一台模拟 VNC 设备断开，通过窗口的“立即重试”恢复。第二个窗口在两个阶段都要保持在线并能发送按键。最后检查两个网关的退出结果、活动连接数和最近设备记录。

| 目的 | 命令 |
| --- | --- |
| 按轮数复现 | `bun run smoke:stability --cycles=50` |
| 连续运行一小时 | `bun run smoke:stability --duration-ms=3600000` |
| 验证已生成的本地包 | `bun run smoke:stability --package --local` |

`--cycles` 和 `--duration-ms` 二选一，值为正整数。达到时间后会完成当前轮并检查关停。脚本使用临时配置，隐藏测试窗口，只连接本机回环地址。它检查连接恢复与会话隔离，真实网络负载和内存趋势需要另行测量。

### 引擎检查

在 `zdesk/` 下复现引擎检查。若已有与源码匹配的 `frontend/dist`，可按下节工作流配置 `ZDESK_PREBUILT_FRONTEND=frontend/dist`。

```sh
cargo fmt --all --check
cargo check --locked -p zdesk --no-default-features
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --lib
cargo test --locked -p zdesk --features desktop --test auth_e2e --test protocol_e2e --test vnc_e2e --test wlshare_e2e
cargo test --locked -p zdesk --lib --no-default-features --features desktop,wlshare -- engine_exit_
```

工作区默认测试会跳过耗时场景、真实钥匙串和容器用例。仍在 `zdesk/` 下执行以下命令，可以复现发布流程单独执行的保活、Apple 视频首帧超时和两个独立 Wasm 工程的宿主库测试。

```sh
cargo test --locked -p zdesk --lib -- --ignored --exact ws::tests::a_browser_that_sends_anything_is_not_expired_for_want_of_a_pong
cargo test --locked -p zdesk --features desktop --test protocol_e2e -- --ignored --exact high_performance_ends_when_the_offer_brings_no_picture
cd frontend
cargo test --locked --manifest-path wasm/apple-adaptive/Cargo.toml --lib
cargo test --locked --manifest-path wasm/egfx/Cargo.toml --lib
```

## 使用 GitHub Actions 发布

普通推送和拉取请求会运行 [LinkDesk 工作流](https://github.com/Link6/LinkDesk/actions/workflows/linkdesk.yml)。Ubuntu 单独安装并检查 React 工作区，构建两个平台共用的内嵌前端，执行 Apple 自适应和 EGFX 两个 Wasm 工程的库测试。Windows x64 和 macOS ARM64 分别检查类型、运行单测、打包并验证窗口。macOS 任务额外执行 Rust 工作区检查、两项慢测试、引擎关停回归和 ZIP 多会话验证。

Windows 和 macOS 都运行 3 轮双会话断线测试。任一必需任务失败都会阻止发布。工作流要求两个 Wasm 工程分别至少通过 12 和 7 项测试。引擎关停分别检查会话管理器 7 项、RDP 子线程 2 项和 wlshare 副屏线程 1 项。两条慢测试按全名核对成功记录。重命名测试或移动模块时，同步更新工作流中的过滤器和计数，避免测试漏跑。可在对应运行的 Artifacts 下载测试包。

1. 同步修改 `app/package.json`、`zdesk/crates/linkdesk-node/Cargo.toml` 及 `zdesk/Cargo.lock` 中的 linkdesk-node 版本。在 `app/docs/CHANGELOG.md` 顶部按原格式增加对应版本的更新记录。
2. 将改动推送到 `main`。若推送的最后一条提交标题恰为 `release: v1.8.3`（用实际版本替换），验证成功后将自动创建对应标签并发布。也可在 Actions 中选择 `main` 手动运行并勾选 `publish`，或推送与项目版本匹配的 `vX.Y.Z` 标签。每个版本选择一种方式即可。
3. 发布任务收集 Windows 安装程序和便携 ZIP、macOS DMG 和 ZIP，以及四个同名校验文件。它检查 ZIP 和摘要，在草稿中上传附件并下载比对，全部一致后发布。已发布版本不会被覆盖。失败时先检查构建日志，只有同一提交的草稿可直接重试。

工作流使用 GitHub 提供的仓库令牌，仅发布任务需要写入仓库内容的权限。Windows 包采用 `--local` 模式，不包含更新清单。需要本地更新目录时请按照[本地更新说明](UPDATES.md)单独签名。

## 在 Windows 手动构建前端

可在 Windows 上先生成一套匹配的前端给两个平台共享，跳过可选的 wasm-opt。以下 PowerShell 命令从 `zdesk` 目录执行，工作路径不含空格。运行前已完成依赖安装。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$env:CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS = "--remap-path-prefix=$PWD=zdesk"
Set-Location frontend
$wasmPack = (Resolve-Path node_modules/wasm-pack/binary/wasm-pack.exe).Path
foreach ($module in 'egfx','apple-adaptive') {
  & $wasmPack build "wasm/$module" --release --target web --no-pack --no-opt
}
bun run tsc -b
bun run vite build
Set-Location ..
$env:ZDESK_PREBUILT_FRONTEND = 'frontend/dist'
node ../app/scripts/build-native.cjs
node ../app/test/smoke/embedded-smoke.cjs --compare
```

设置 `ZDESK_PREBUILT_FRONTEND` 后，修改前端源码要同步重建 `frontend/dist`。回到常规开发流程时，在新终端中使用默认构建即可。
