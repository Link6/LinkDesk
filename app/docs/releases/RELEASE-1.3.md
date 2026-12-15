# LinkDesk v1.3.0 验收记录

2026-12-13 · Windows x64 · 配套 zDesk 前端沿用 `linkdesk-v1.0.0`（7e8105a）。

## 单独保存

- 「编辑设备」和「手动连接」新增独立的「保存」按钮和 Ctrl+S。密码可以留空，Mac 和 RDP 仍需填写账户。保存操作不探测远端、不启动网关、不打开远程窗口。首页的附近设备发现照常工作。
- 「最近使用」按保存或打开顺序显示设备。未连接的设备显示「已保存，未连接」。手动保存的设备不占 20 条自动历史记录的限额。修改别名和使用偏好会保留原连接时间、收藏以及加密密码。
- 「保存」时如明确勾选本机加密，会保存未经远端验证的密码。「打开远程桌面」会在登录成功后保存。单独保存时更改账户、主地址、端口或连接模式会要求确认清除原密码。未勾选时，独立保存请求不携带密码。
- 修改地址后仍使用原设备记录，旧地址可用于新设备。若目标地址及端口已属于另一条记录，提示用户检查，无覆盖写入。

## 验收结果

- 55 项单元测试通过。验证保存后重读、历史淘汰、地址变更、重复地址和连接时间。
- Electron 首页测试通过，覆盖常规与窄屏布局、点击与 Ctrl+S、重复提交、错误重试、取消与确认清除原密码、附近设备重新发现和手动地址。
- 开发版和发布目录测试通过。保存测试使用临时用户配置，拦截目标路由、探测、唤醒和网关启动，验证这些调用次数和新开的远程窗口数量都为零。核对随机密码的加密输出与本机存储的密文一致。
- 发布版测试覆盖离线加密保存后复用、正常连接成功后才写入、隔离、删除、全屏、键盘和多窗口。远程连接使用本机模拟 VNC 和模拟 Mac 按键布局。密码测试在网关入口核对随机测试值。未使用真实账户或外部主机。
- 安装程序通过 `--verify` 临时解压检查。已验证版本号、文件摘要、程序资源、配套网关及更新清单签名。未安装或替换现有应用，未做 Windows 发布者签名。

## 复测

```powershell
node --test test/*.test.cjs
bun run smoke:home
bun run smoke:save
bun run smoke
bun run smoke:package
.\node_modules\electron\dist\electron.exe test/save-device-smoke.cjs --package
.\node_modules\electron\dist\electron.exe test/password-smoke.cjs --package
node test/verify-release.cjs
```

| 文件 | SHA-256 |
| --- | --- |
| LinkDesk-v1.3.0-Setup-x64.exe | `47c75b176166929594263d4e6b72e23dc72ceabc980efcf7cf076bd63b4f558c` |
| LinkDesk-v1.3.0-Windows-x64.zip | `e433e803a0d6d2537f88cdbb682eb521ef7d6656925fdd57a8e38a21c47cd10a` |
