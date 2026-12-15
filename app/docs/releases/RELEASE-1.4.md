# LinkDesk v1.4.0 验收记录

2026-12-13 · Windows x64 · 配套 zDesk 前端沿用 `linkdesk-v1.0.0`（7e8105a），网关为 zDesk 0.0.549。本次改动在 LinkDesk 桌面端。

## 连接状态

- 在首页对单台已保存设备测量 TCP 建连耗时。会话中的标题栏和全屏工具栏提供 TCPing 入口。左下角可选显示 TCP、估算帧率和图像数据速率。主窗口与第二显示器共用一组数据。
- 会话连接后默认每 30 秒检测一次当前线路。单次检测会建立并关闭一个额外的 TCP 连接，可能留在服务器连接记录中。可在「连接设置」关闭自动检测。断开或重连时暂停自动检测。备用地址选择有独立的主地址可达性检查。
- 检测可能包含域名解析，无法代替正在使用的会话往返时间或输入到画面的总耗时。趋势图按采样次序排列。最近 20 次检测结果仅在内存保留。失败不计为零延迟，不折算成丢包率。

## 验收结果

- 72 项单元测试全部通过。覆盖计时、取消、重复点击、失败样本、统计、配置兼容、模拟显示器变化和窗口恢复。
- Electron 首页测试通过。覆盖设备列表、收藏、连接详情、窄窗口、TCPing 状态、编辑保存和偏好设置。
- 开发目录和发布目录均通过模拟 VNC 与 Mac 键位测试。确认手动检测、趋势图、浮层、全屏切换、键盘、并发会话与备用地址选择。迷你防误触下远端未收到测试键鼠操作，允许操作后能收到点击，恢复防误触后双击只还原本地窗口。
- 发布目录另用真实时钟和回环服务进行自动刷新测试。一次实际采样间隔为 30.003 秒，服务器新增一次连接，图表新增一个点。关闭后等待 31.5 秒未出现额外连接。重新开启后恢复刷新。
- 用模拟对话框验证关闭保护。取消后保留文字草稿和窗口焦点，有待完成的文件选择时会单独提示，确认后能正常断开。强制退出、进程崩溃等情况无法保护未完成操作。
- 通过发布目录的离线保存和密码回归。使用临时配置与随机测试值，验证保存时没有网络和网关调用、加密写入、重连、隔离、清除和确认重置。
- 安装程序 `--verify` 临时解压校验通过。程序版本、两个发布文件摘要、应用资源、网关及更新清单签名均已核验。未安装或替换现有程序。Windows 应用和安装程序未做发布者签名。
- 未连接用户的真实设备。实际 Mac 高性能模式、RDP、跨网延迟、物理副屏热插拔和跨机器文件共享仍需对应硬件及网络实测。

## 复测

```powershell
node --test test/*.test.cjs
.\node_modules\electron\dist\electron.exe test/home-smoke.cjs
.\node_modules\electron\dist\electron.exe test/smoke.cjs
.\node_modules\electron\dist\electron.exe test/smoke.cjs --package --live-timer
.\node_modules\electron\dist\electron.exe test/save-device-smoke.cjs --package
.\node_modules\electron\dist\electron.exe test/password-smoke.cjs --package
node test/verify-release.cjs
Start-Process -FilePath .\dist\LinkDesk-v1.4.0-Setup-x64.exe -ArgumentList '--verify' -WindowStyle Hidden -Wait -PassThru
```

| 文件 | SHA-256 |
| --- | --- |
| LinkDesk-v1.4.0-Setup-x64.exe | `64dfb7523d21e2749b3888093257a4fe64f31c38d5f6bb89adeca45e2bf5ab3f` |
| LinkDesk-v1.4.0-Windows-x64.zip | `23186785b684ea39a93028301b1632a6f14f5a1c075dc7d600a82c8ab0597b81` |
