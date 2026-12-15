// @ts-check
/** @import { FileDialogApi, FileDialogAnswer, FileDialogDetails } from '../../../../contracts/file-dialog.ts' */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useHostKey } from '../hooks/useHostKey.ts'

function formatSize(bytes) {
  let unit = 0
  while (bytes >= 1024 && unit < 4) {
    bytes /= 1024
    unit++
  }
  return bytes.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][unit]
}

/** @typedef {{ api: FileDialogApi, onReady?: () => void }} DialogProps */

/** @param {DialogProps} props */
export function FileDialog(props) {
  const key = useHostKey(props.api)
  return <FilePrompt key={key} {...props} />
}

/** @param {DialogProps} props */
function FilePrompt({ api, onReady }) {
  const form = useRef(/** @type {HTMLFormElement | null} */ (null))
  const answered = useRef(false)
  const ready = useRef(false)
  const usernameField = useRef(/** @type {HTMLInputElement | null} */ (null))
  const portField = useRef(/** @type {HTMLInputElement | null} */ (null))
  const passwordField = useRef(/** @type {HTMLInputElement | null} */ (null))
  const rememberField = useRef(/** @type {HTMLInputElement | null} */ (null))
  const directoryField = useRef(/** @type {HTMLSelectElement | null} */ (null))
  const sendButton = useRef(/** @type {HTMLButtonElement | null} */ (null))
  const chooseButton = useRef(/** @type {HTMLButtonElement | null} */ (null))
  const [details, setDetails] = useState(/** @type {FileDialogDetails | null} */ (null))
  const [folder, setFolder] = useState('')
  const [direct, setDirect] = useState(true)
  const [reusable, setReusable] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [message, setMessage] = useState('')
  const name = details ? '发往 ' + (details.name || details.host) : ''
  const tip = details?.mode.startsWith('ard')
    ? '需要 SFTP。请在远端 Mac 的「系统设置 → 通用 → 共享」中开启「远程登录」。'
    : '远端需要开启 SFTP 服务。请使用远端允许通过 SFTP 登录的账户。'

  /** @param {FileDialogAnswer} value */
  function finish(value) {
    if (answered.current) return
    answered.current = true
    passwordField.current.value = ''
    sendButton.current.disabled = true
    api.answer(value)
  }
  function error(message, field) {
    setMessage(message)
    field.current.focus()
  }
  useEffect(() => {
    let disposed = false
    const element = form.current
    const doc = element.ownerDocument
    const win = doc.defaultView
    function escape(event) {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      // A standalone window may have no focused field while details load.
      // Embedded forms only handle their own key events.
      const ownWindow = element.parentElement === doc.body && doc.body.childElementCount === 1
      if (!ownWindow && !event.composedPath().includes(element) && !element.contains(doc.activeElement)) return
      event.preventDefault()
      finish(null)
    }
    win.addEventListener('keydown', escape)
    api
      .details()
      .then((info) => {
        if (disposed || answered.current) return
        if (!info) return finish(null)
        setDetails(info)
        setFolder(info.folder)
        setDirect(info.method !== 'shared')
        setReusable(!!info.cached)
      })
      .catch(() => {
        if (!disposed) setMessage('无法读取文件信息，请取消后重试。')
      })
    return () => {
      disposed = true
      win.removeEventListener('keydown', escape)
    }
  }, [api])
  useLayoutEffect(() => {
    if (!details || ready.current || answered.current) return
    ready.current = true
    const target = !details.username ? usernameField : details.cached ? sendButton : passwordField
    const focus = details.method === 'shared' ? (details.folder ? sendButton : chooseButton) : target
    focus.current.focus()
    onReady?.()
  }, [details, onReady])

  async function choose() {
    if (choosing || answered.current || !details) return
    setChoosing(true)
    setMessage('')
    let selected
    try {
      selected = await api.choose()
    } catch {
      if (form.current && !answered.current) setMessage('无法打开目录选择窗口。')
    }
    if (!form.current || answered.current) return
    flushSync(() => {
      if (selected) setFolder(selected)
      setChoosing(false)
    })
    const target = selected || folder ? sendButton : chooseButton
    target.current?.focus()
  }
  function matches() {
    return (
      !!details?.cached &&
      usernameField.current.value.trim() === details.username &&
      Number(portField.current.value) === details.port
    )
  }
  function onInput() {
    setMessage('')
    setReusable(matches())
  }
  function submit(event) {
    event.preventDefault()
    if (choosing || answered.current || !details) return
    if (!direct) {
      if (!folder) return error('请先选择共享目录。', chooseButton)
      return finish({ method: 'shared' })
    }
    const username = usernameField.current.value.trim()
    const port = portField.current.value.trim()
    const password = passwordField.current.value
    if (!username || /[\x00-\x1f]/.test(username)) return error('请输入远端用户名。', usernameField)
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
      return error('端口应为 1 到 65535。', portField)
    }
    const match = matches()
    if (!password && !match) return error('请输入 SFTP 密码。', passwordField)
    const directory = directoryField.current.value
    if (directory !== 'Downloads' && directory !== 'Desktop' && directory !== '.') {
      return error('请选择保存目录。', directoryField)
    }
    finish({
      method: 'sftp',
      username,
      port: Number(port),
      password,
      directory,
      remember: match !== reusable ? match && details.canRemember : rememberField.current.checked
    })
  }

  return (
    <form id="form" ref={form} onSubmit={submit} onInput={onInput} noValidate autoComplete="off">
      <header>
        <img alt="" src="./assets/brand.svg" width="28" height="28" draggable="false" />
        <h1>发送文件</h1>
        <button type="button" id="close" onClick={() => finish(null)} aria-label="关闭">
          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3L13 13M13 3L3 13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <main>
        <section className="card" aria-label="本次发送">
          <div className="row">
            <strong id="name" title={name}>
              {name}
            </strong>
            <span id="count">{details && details.files.length + ' 个文件 · ' + formatSize(details.bytes)}</span>
          </div>
          <p id="host" title={details?.host}>
            {details?.host}
          </p>
          <ul id="files" aria-label="待发送的文件">
            {details?.files.map((file, index) => (
              <li key={index} title={file}>
                {file}
              </li>
            ))}
          </ul>
        </section>
        <fieldset className="method" aria-label="发送方式">
          <label>
            <input
              id="sftp"
              checked={direct}
              onChange={() => flushSync(() => setDirect(true))}
              type="radio"
              name="method"
              value="sftp"
            />
            直传到远端
          </label>
          <label>
            <input
              id="shared"
              checked={!direct}
              onChange={() => flushSync(() => setDirect(false))}
              type="radio"
              name="method"
              value="shared"
            />
            共享目录
          </label>
        </fieldset>
        <fieldset id="direct" aria-label="SFTP 设置" hidden={!direct || !details} disabled={!direct}>
          <p id="tip" className="hint">
            {tip}
          </p>
          <div className="fields" key={details ? 'ready' : 'loading'}>
            <label>
              远端用户名
              <input
                id="username"
                ref={usernameField}
                defaultValue={details?.username}
                spellCheck="false"
                autoCapitalize="off"
                placeholder="账户名"
                required
              />
            </label>
            <label>
              端口
              <input id="port" ref={portField} defaultValue={details?.port} inputMode="numeric" maxLength={5} required />
            </label>
            <label>
              保存到
              <select id="directory" ref={directoryField} defaultValue={details?.directory}>
                <option value="Downloads">下载</option>
                <option value="Desktop">桌面</option>
                <option value=".">主目录</option>
              </select>
            </label>
          </div>
          <label className="password">
            SFTP 密码
            <input
              id="password"
              ref={passwordField}
              required={!reusable}
              placeholder={reusable ? '留空使用本次会话已记住的密码' : '输入远端账户密码'}
              type="password"
              autoComplete="new-password"
              spellCheck="false"
            />
          </label>
          <label className="save" hidden={!details?.canRemember}>
            <input
              id="remember"
              ref={rememberField}
              key={String(reusable)}
              defaultChecked={reusable && details.canRemember}
              disabled={!details?.canRemember}
              type="checkbox"
            />
            仅在本次会话中加密记住密码
          </label>
        </fieldset>
        <fieldset id="sharing" aria-label="共享目录设置" hidden={direct || !details} disabled={direct}>
          <p className="hint">选用两台电脑已共享或同步的目录。LinkDesk 会将文件复制到这里。</p>
          <div className="card destination">
            <div className="row">
              <strong>目标目录</strong>
              <button id="choose" ref={chooseButton} onClick={choose} disabled={choosing} type="button">
                {folder ? '更换目录' : '选择目录'}
              </button>
            </div>
            <p id="folder">{folder || '尚未选择目录'}</p>
          </div>
          <p className="hint">普通本机目录只会保留本地副本。使用同步目录时，请在远端确认同步完成。</p>
        </fieldset>
      </main>
      <footer>
        <p id="error" role="alert">
          {message}
        </p>
        <button type="button" id="cancel" onClick={() => finish(null)}>
          取消
        </button>
        <button
          type="submit"
          id="send"
          ref={sendButton}
          disabled={!details || answered.current || choosing || (!direct && !folder)}
        >
          发送
        </button>
      </footer>
    </form>
  )
}
