# LinkDesk v1.1.0 验收记录

2026-12-13 · Windows x64 · 配套 zDesk 前端沿用 `linkdesk-v1.0.0`

## 密码保护

- 用户明确勾选后，主进程通过 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 异步加密，Windows 通过 DPAPI 保护密钥。收到远程桌面连接成功的状态后，才提交密文。保护不可用时停止保存。
- 每条记录只允许其原设备、主机、端口、账号和协议模式复用。在密文内再次校验对应关系。发现地址变化、选择备用地址或密文损坏时不复用。设备列表只提供是否已保存的标记。
- 用户主动忘记密码、清空、移除设备、历史记录淘汰都会移除相关密文。删除会使等待登录的旧保存请求失效。删除不会断开已建立的连接，也不能清理外部备份。
- 保护范围是本机静态存储。使用时密码会在内存中短暂存在。网关启动用的临时加密配置与随机主密钥文件完成启动后删除，下次启动还会清理此前异常中断遗留的文件。同一 Windows 用户权限下的恶意程序仍存在风险。地址匹配无法证明 IP 对应的实体设备未变更。

## 本机检查

- 51 项 Node 测试通过。新增范围包括设备身份、加密服务不可用、写入时机、并发清除、密文错配、历史淘汰和异常退出清理。
- Electron Windows 实测使用隔离配置、随机测试值和两个本机回环服务。开发与发布目录均验证加密保存、按设备重连、备用地址拒绝、选择性删除、全部删除及页面返回值。独立重启测试验证跨进程解密、篡改拒绝及移除。界面测试覆盖输入框清理和两种窗口大小。
- 密码集成测试在启动网关前核对随机值，然后连接无需认证的模拟 VNC 服务。未使用真实用户密码或外部设备，未验证真实 Mac、Windows RDP 认证。
- 安装程序以 `--verify` 模式临时解压成功。未实际安装。更新清单签名、程序版本、ZIP 及安装程序摘要已检查。安装程序没有 Windows 发布者签名。

## 复测

在桌面端目录使用 Windows x64 和已安装依赖运行。

```powershell
node --test test/*.test.cjs
node test/password-restart.cjs
bun run smoke:home
bun run smoke:password
bun run smoke:package
.\node_modules\electron\dist\electron.exe test/password-smoke.cjs --package
node test/verify-release.cjs
```

| 文件 | SHA-256 |
| --- | --- |
| LinkDesk-v1.1.0-Setup-x64.exe | `7e3addd21b084c2d44476dc4d8044919035357d9299a67e1f4cf4460a43fc89a` |
| LinkDesk-v1.1.0-Windows-x64.zip | `20adc0d4106c9a58f44c60acbd4ff937141918697061423f02915e843792596e` |
