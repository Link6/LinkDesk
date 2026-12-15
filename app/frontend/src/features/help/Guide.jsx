import { closeDialog } from '../../components/dialog.js'
import { useDesktop } from '../../hooks/useDesktop.js'

export function Guide({ ref }) {
  const { macHost, primaryKey } = useDesktop()
  return (
    <dialog ref={ref} id="guide" aria-labelledby="guide-title">
      <header>
        <h2 id="guide-title">使用帮助</h2>
        <button className="icon-button close" onClick={closeDialog} aria-label="关闭">
          <svg className="icon">
            <use href="#x" />
          </svg>
        </button>
      </header>
      <h3>连接 Mac</h3>
      <p>
        在 Mac 的「系统设置 → 通用 →
        共享」中打开「屏幕共享」，并允许自己的账户访问。两台设备接入同一局域网后，在「附近设备」中选择 Mac。
      </p>
      <h3>通过地址连接</h3>
      <p>
        按 <kbd data-modifier="">{primaryKey}</kbd> + <kbd>L</kbd> 输入主机名或 IP，例如 <code>192.168.1.8:5900</code> 或{' '}
        <code>[::1]:5900</code>。连接 Windows 时，请先启用远程桌面，并选择 RDP 模式。
      </p>
      <h3>切换远程窗口</h3>
      <p>
        在首页按 <kbd data-modifier="">{primaryKey}</kbd> + <kbd>F</kbd> 筛选设备。点击会话工作区中的设备，或按{' '}
        <kbd data-modifier="">{primaryKey}</kbd> + <kbd>1</kbd> 至 <kbd>9</kbd> 返回对应的远程窗口。
      </p>
      <h3>检测 TCP 延迟</h3>
      <p>
        在「最近使用」或「我的收藏」点击「测延迟」，只检测选中的设备。会话中检测实际使用的主地址或备用地址，未连接时检测保存的主地址。超过
        90 秒的读数会标为过期。点击读数可重测，在「连接详情」查看平均耗时、抖动和失败次数。
      </p>
      <p>
        点击远程窗口标题栏或全屏工具栏中的 TCPing 读数，可以查看最近 20 次检测的趋势，或在左下角显示状态。自动检测每 30
        秒单独建立一次 TCP 连接，可在「连接设置」中关闭。
      </p>
      <h3>全屏和输入</h3>
      <p>
        顶部工具栏默认全透明，在「工具 → 显示 →
        悬浮栏背景」可切换为轻磨砂或高对比。自动收起后，点标题栏中间的「工具栏」重新展开。
      </p>
      <p>
        点「全屏」进入沉浸模式，鼠标移到屏幕顶部中央找回工具栏。按键卡住时，在「输入」中点「释放按键」。在「输入 →
        文字」用本机输入法选词，按 <kbd data-modifier="">{primaryKey}</kbd> + <kbd>Enter</kbd>{' '}
        发送。远端未确认文字时会保留草稿。
      </p>
      <p>
        迷你置顶默认开启防误触，双击画面即可还原。需要在小窗操作时点击「防误触」切换到「可操作」，此时用「还原」按钮退出小窗。剪贴板设置不受影响。
      </p>
      <h3>传输文件</h3>
      <p>
        在本机复制文件，点入远程画面后按 Ctrl+V（Mac 上按
        ⌘V）。也可以把文件拖进画面，或点悬浮栏的「发文件」多选文件。核对收件设备、文件和保存位置后，点「发送」。
      </p>
      <p>
        直传需要远端支持 SFTP
        和密码登录。第一次直传请核对主机指纹。也可以选择两端已挂载的共享目录，普通本机目录只会保留本地副本。接收文件请用「工具
        → 传输 → 从共享目录接收」。
      </p>
      <h3>保存设备偏好</h3>
      <p>
        选择使用场景，再调整显示和剪贴板等选项。点击「保存」或按 <kbd data-modifier="">{primaryKey}</kbd> + <kbd>S</kbd>{' '}
        可单独保存设备，无需密码，也不会连接。按回车则打开远程桌面。选择「恢复默认偏好」可重新跟随全局设置。
      </p>
      <h3>管理密码</h3>
      <p>
        输入密码后可选择「在本机加密保存密码」。单独保存时不会验证密码。下次使用相同设备记录、主地址、端口、账户和模式时，留空即可使用已保存的密码。改用备用地址时需要重新输入。可在连接窗口忘记单个密码，或在「连接设置」清除全部密码。
      </p>
      <h3>在外连接与网络唤醒</h3>
      <p>
        在「网络与唤醒」填写同一设备的备用地址，可指定端口。手动唤醒会向本地网络发送唤醒包，远端是否响应取决于网络和电源设置。
      </p>
      <section id="mac-guide" hidden={!macHost}>
        <h3>从 Mac 控制其他电脑</h3>
        <p>点击会话工具栏的「全屏」进入沉浸模式。点窗口左上角的绿色按钮进入 macOS 全屏时，系统可能保留部分快捷键。</p>
        <p>
          控制另一台 Mac 时，⌘ 按原样发送。控制 Windows 时，⌘C、⌘V、⌘Z 等常用组合键会转换为相应的 Ctrl
          组合。在「更多」中可关闭「Mac 按键转换」。若组合键被本机拦截，可使用屏幕键盘。
        </p>
      </section>
      <section id="windows-guide" hidden={macHost}>
        <h3>从 Windows 控制 Mac</h3>
        <p>点击远程画面后，绿色快捷键图标表示系统键已交给 Mac。按 Ctrl + Alt + F12 交还 Windows。F11 切换全屏。</p>
        <p>
          关闭转换时，Win 对应 ⌘，Alt 对应 ⌥，Ctrl 保持原样。轻按 Caps Lock 发送 Control +
          空格，长按半秒开启大写，再轻按关闭。
        </p>
        <p>
          打开「转换 Windows 快捷键」后可使用下列组合。终端中需要发送原始 Ctrl 时，使用右
          Ctrl。远程窗口工具栏可打开屏幕键盘。
        </p>
        <table aria-label="快捷键转换示例">
          <thead>
            <tr>
              <th>操作</th>
              <th>Windows</th>
              <th>Mac</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>复制、粘贴</td>
              <td>左 Ctrl + C / V</td>
              <td>⌘ + C / V</td>
            </tr>
            <tr>
              <td>撤销</td>
              <td>左 Ctrl + Z</td>
              <td>⌘ + Z</td>
            </tr>
            <tr>
              <td>重做</td>
              <td>左 Ctrl + Y</td>
              <td>⌘ + ⇧ + Z</td>
            </tr>
            <tr>
              <td>按词移动</td>
              <td>左 Ctrl + ← / →</td>
              <td>⌥ + ← / →</td>
            </tr>
          </tbody>
        </table>
      </section>
    </dialog>
  )
}
