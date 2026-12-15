import { PingButton } from '../../components/PingButton.jsx'
import { closeDialog } from '../../components/dialog.js'
import { modes, statusOf } from '../devices/labels.js'

function Details({ session, readings }) {
  const report = readings.report(session)
  const hint = {
    failed: '请核对地址、共享权限和账户。若需修改参数，请先关闭该远程窗口，再从最近使用中连接。',
    reconnecting: '保持远程窗口打开，等待网络恢复。若仍无法连接，可关闭窗口后尝试备用地址。',
    waiting: '请返回对应远程窗口，确认显示和声音选项后开始会话。'
  }[session.status]
  const detail = [session.detail, hint].filter(Boolean).join(' ')
  return (
    <article>
      <div className="diag-heading">
        <h3>{session.name + ' · ' + statusOf(session)}</h3>
        <PingButton device={session} readings={readings} />
      </div>
      <p className="diag-target">{[modes[session.mode], report.route, session.host].filter(Boolean).join(' · ')}</p>
      <div className="ping-stats">
        <span title="仅统计成功连接的平均耗时">
          平均<b className="ping-avg">{report.avg}</b>
        </span>
        <span title="相邻两次成功检测的耗时差绝对值的平均值">
          抖动<b className="ping-jitter">{report.jitter}</b>
        </span>
        <span title="最近 20 次采样中失败的次数和总采样数">
          失败 / 采样<b className="ping-failures">{report.failures}</b>
        </span>
      </div>
      <p className="ping-time">{report.stamp ? '上次检测 ' + report.stamp : '尚无 TCP 采样'}</p>
      <p className="diag-detail" hidden={!detail}>
        {detail}
      </p>
    </article>
  )
}

export function Diagnostics({ state, readings }) {
  return (
    <dialog ref={readings.dialog} id="diagnostics" aria-labelledby="diag-title">
      <header>
        <h2 id="diag-title">连接详情</h2>
        <button className="icon-button close" onClick={closeDialog} aria-label="关闭">
          <svg className="icon">
            <use href="#x" />
          </svg>
        </button>
      </header>
      <div id="diag-sessions">
        {state.sessions.length
          ? state.sessions.map((session) => <Details key={session.id} session={session} readings={readings} />)
          : '远程窗口已全部关闭。'}
      </div>
      <p className="note">TCPing 测量到远端端口的连接耗时。画面和操作延迟还受编码、解码等因素影响。点击读数可重新检测。</p>
      <p id="diag-error" role="alert">
        {readings.error}
      </p>
      <p className="note" id="diag-discovery">
        {state.problem || '在局域网内发现 ' + state.devices.length + ' 台设备。'}
      </p>
    </dialog>
  )
}
