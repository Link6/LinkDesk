import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { closeDialog } from '../../components/dialog.js'
import { useDesktop } from '../../hooks/useDesktop.js'
import { errorMessage } from '../../services/client.ts'

function Switch({ id, state, setError }) {
  const { invoke } = useDesktop()
  const [pending, setPending] = useState(null)
  async function change(event) {
    const value = event.target.checked
    setPending(value)
    setError('')
    try {
      await invoke('settings', { [id]: value })
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setPending(null)
    }
  }
  return (
    <input
      type="checkbox"
      role="switch"
      id={id}
      checked={pending ?? !!state.preferences[id]}
      disabled={pending !== null}
      onChange={change}
    />
  )
}

export function Preferences({ ref, state, confirm, reload }) {
  const { invoke, macHost, onUpdate } = useDesktop()
  const prompt = useRef(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [available, setAvailable] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => onUpdate(result => {
    setStatus(result.message)
    if (result.available) setAvailable(true)
  }), [onUpdate])
  const savedCount = state.recent.filter((record) => record.passwordSaved).length
  useImperativeHandle(
    ref,
    () => ({
      open() {
        setError('')
        prompt.current.showModal()
      }
    }),
    []
  )
  function clear() {
    confirm('清除全部已保存密码？', '下次连接这些设备需要重新输入密码。收藏和连接偏好会保留。', '全部清除', async () => {
      setError('')
      try {
        await invoke('clearPasswords')
        await reload()
      } catch (error) {
        setError(errorMessage(error))
      }
    })
  }
  async function update(source) {
    if (busy) return
    const install = source === 'install'
    setBusy(true)
    setError('')
    setStatus(install ? '正在准备更新…' : '正在检查版本…')
    try {
      const result = install ? await invoke('installUpdate') : await invoke('checkUpdate', source)
      setStatus(result.message || (result.available ? '可更新至 ' + result.available : ''))
      if (!install || result.launched) setAvailable(!!result.available)
    } catch (error) {
      setError(errorMessage(error))
      setStatus('')
      setAvailable(false)
    } finally {
      setBusy(false)
    }
  }
  return (
    <dialog ref={prompt} id="preferences" aria-labelledby="pref-title">
      <header>
        <h2 id="pref-title">连接设置</h2>
        <button className="icon-button close" onClick={closeDialog} aria-label="关闭">
          <svg className="icon">
            <use href="#x" />
          </svg>
        </button>
      </header>
      <label className="setting" hidden={macHost}>
        <span>
          转换 Windows 快捷键<small>控制 Mac 时转换左 Ctrl 组合键，右 Ctrl 保持原样。</small>
        </span>
        <Switch id="smartKeys" state={state} setError={setError} />
      </label>
      <label className="setting">
        <span>
          自动开始会话<small>使用默认显示选项。关闭后，可以在每次连接前选择显示参数。</small>
        </span>
        <Switch id="autoStart" state={state} setError={setError} />
      </label>
      <label className="setting">
        <span>
          最大化打开远程窗口<small>连接后可在会话工具栏进入沉浸式全屏。</small>
        </span>
        <Switch id="fullscreen" state={state} setError={setError} />
      </label>
      <label className="setting">
        <span>
          自动检测 TCP 延迟<small>每 30 秒检测已连接的设备。关闭后仍可手动检测。</small>
        </span>
        <Switch id="autoPing" state={state} setError={setError} />
      </label>
      <div className="setting saved-list">
        <span>
          本机保存的密码
          <small id="saved-count" role="status">
            {savedCount
              ? '已为 ' + savedCount + ' 台设备保存密码'
              : state.passwordStorage
                ? '输入密码后可选择加密保存'
                : '本机加密不可用'}
          </small>
        </span>
        <button className="link" id="clear-passwords" disabled={!savedCount} onClick={clear}>
          全部清除
        </button>
      </div>
      <div id="app-updates">
        <label className="setting">
          <span>
            自动检查更新<small>启动时及每 6 小时检查 GitHub 正式版，确认后下载并安装。</small>
          </span>
          <Switch id="autoUpdate" state={state} setError={setError} />
        </label>
        <div className="updates">
          <button id="update-check" disabled={busy} onClick={() => update('github')} className="link">
            检查 GitHub
          </button>
          <button id="update-folder" hidden={macHost} disabled={busy} onClick={() => update('choose')} className="link">
            选择更新目录
          </button>
          <button hidden={macHost} disabled={busy} onClick={() => update('directory')} className="link">
            检查目录
          </button>
          <button id="update-install" className="primary" disabled={busy} hidden={!available} onClick={() => update('install')}>
            安装更新
          </button>
        </div>
        <p className="note" id="update-status" role="status">
          {status}
        </p>
      </div>
      <p id="pref-error" role="alert">
        {error}
      </p>
    </dialog>
  )
}
