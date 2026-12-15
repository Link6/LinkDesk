# LinkDesk v1.2.0 验收记录

2026-12-13 · Windows x64 · 配套 zDesk 前端沿用 `linkdesk-v1.0.0`（7e8105a）。

## 窗口和悬浮栏

- 首页和远程会话使用 Windows 原生窗口控制按钮。远程窗口在 38 像素高的浅蓝、浅粉标题栏显示设备与连接状态。全屏时移除标题栏及其预留区域。
- 展开与收起悬浮栏不改变远程桌面的可用尺寸。空闲时普通窗口约 4 秒后收起，迷你和全屏窗口约 2 秒后收起。操作工具栏或展开面板时暂停自动收起。
- 普通窗口点标题栏中间的「工具栏」，全屏时将鼠标移到顶部中央。Mac 模式按画面尺寸估算菜单高度。点「工具 → 显示 → 悬浮栏背景」选择全透明、轻磨砂或高对比。全透明是默认值。
- 预览图来自 Electron 窗口内容截图，右上角系统绘制的窗口按钮未包含在图中。桌面背景和菜单由本机测试程序绘制。

## 验收范围

- 52 项单元测试通过。首页模拟测试检查常规及窄窗口、标题安全区、可拖动样式、非拖动控件、弹窗布局和设备偏好。
- 开发版和发布目录的 Electron 回环测试通过。覆盖窗口最大化、最小化、还原、全屏进出、顶部中央唤出、自动收起、迷你置顶、三档背景、重连保留设置、缩放后点击坐标、屏幕键盘、会话菜单和多窗口。
- 发布目录的密码测试使用临时配置及随机测试值，检查 Windows 加密、重连、设备隔离、单个忘记和清空。
- 本轮模拟 VNC 和 Mac 布局，未连接真实 Mac、RDP 主机或真实第二显示器。窗口状态切换通过 Electron 调用测试，未手动拖动、双击标题栏或验证 Windows 贴靠菜单。
- 已校验更新清单签名、文件摘要、程序版本、前端和网关。安装包通过 `--verify` 解压检查，未安装或更新现有应用。未做 Windows 发布者签名。

## 复测

```powershell
node --test test/*.test.cjs
bun run smoke:home
bun run smoke
bun run smoke:package
.\node_modules\electron\dist\electron.exe test/password-smoke.cjs --package
node test/verify-release.cjs
```

| 文件 | SHA-256 |
| --- | --- |
| LinkDesk-v1.2.0-Setup-x64.exe | `39945a86b97fb5bcb5beff42edb8c4b00ae885940e345d08e4ae0f444da01b9d` |
| LinkDesk-v1.2.0-Windows-x64.zip | `84de609a5f199924aeb2e67473f0c99a9114f802738b64782865d35ccf6ea22d` |
