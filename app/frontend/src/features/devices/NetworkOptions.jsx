import { useRef, useState } from 'react'
import { useWake } from '../../hooks/useDesktop.js'

export function NetworkOptions({
  network, backup, setBackup, useBackup, setUseBackup, autoBackup, setAutoBackup, resetPassword, wakeMac
}) {
  const [wakeStatus, setWakeStatus] = useState('需在同一局域网中，并在远端启用网络唤醒。')
  const { wake, waking } = useWake(setWakeStatus)
  const macInput = useRef(null)
  return (
    <div id="network-panel" hidden={!network}>
      <label>
        备用地址
        <input
          id="backup"
          defaultValue={backup}
          onInputCapture={(event) => setBackup(event.currentTarget.value)}
          type="text"
          placeholder="主机名、Tailscale 地址或 IP:端口"
          autoComplete="off"
          spellCheck="false"
        />
      </label>
      <label className="option">
        <input
          type="checkbox"
          id="useBackup"
          checked={useBackup}
          onChange={(event) => {
            resetPassword()
            setUseBackup(event.target.checked)
          }}
        />
        本次使用备用地址
      </label>
      <label className="option">
        <input
          type="checkbox"
          id="autoBackup"
          checked={autoBackup}
          onChange={(event) => setAutoBackup(event.target.checked)}
        />
        主地址不可达时使用备用地址
      </label>
      <p className="note">备用地址需手动输入密码。使用 Tailscale 时，请先在系统中连接网络。</p>
      <hr />
      <label htmlFor="wakeMac">网卡 MAC 地址</label>
      <div className="wake-row">
        <input
          id="wakeMac"
          ref={macInput}
          defaultValue={wakeMac || ''}
          placeholder="AA:BB:CC:DD:EE:FF"
          maxLength={17}
          autoComplete="off"
          spellCheck="false"
        />
        <button
          className="link"
          type="button"
          id="wake"
          disabled={waking}
          onClick={() => wake(macInput.current.value.trim())}
        >
          唤醒
        </button>
      </div>
      <p id="wake-status" className="note" role="status">
        {wakeStatus}
      </p>
    </div>
  )
}
