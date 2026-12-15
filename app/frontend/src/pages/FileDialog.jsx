import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

const byId = (id) => document.getElementById(id)

function formatSize(bytes) {
  let unit = 0
  while (bytes >= 1024 && unit < 4) {
    bytes /= 1024
    unit++
  }
  return bytes.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][unit]
}

export function FileDialog({ api }) {
  const answered = useRef(false)
  const [details, setDetails] = useState(null)
  const [folder, setFolder] = useState('')
  const [direct, setDirect] = useState(true)
  const [reusable, setReusable] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [message, setMessage] = useState('')
  const name = details ? '发往 ' + (details.name || details.host) : ''
  const tip = details?.mode.startsWith('ard')
    ? '需要 SFTP。请在远端 Mac 的「系统设置 → 通用 → 共享」中开启「远程登录」。'
    : '远端需要开启 SFTP 服务。请使用远端允许通过 SFTP 登录的账户。'

  function finish(value) {
    if (answered.current) return
    answered.current = true
    byId('password').value = ''
    byId('send').disabled = true
    api.answer(value)
  }
  function error(message, id) {
    setMessage(message)
    byId(id).focus()
  }
  useEffect(() => {
    function escape(event) {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault()
        finish(null)
      }
    }
    window.addEventListener('keydown', escape)
    api
      .details()
      .then((info) => {
        if (!info || answered.current) return finish(null)
        setDetails(info)
        setFolder(info.folder)
        setDirect(info.method !== 'shared')
        setReusable(!!info.cached)
      })
      .catch(() => setMessage('无法读取文件信息，请取消后重试。'))
    return () => window.removeEventListener('keydown', escape)
  }, [])
  useLayoutEffect(() => {
    if (!details) return
    const target = !details.username ? 'username' : details.cached ? 'send' : 'password'
    byId(details.method === 'shared' ? (details.folder ? 'send' : 'choose') : target).focus()
    document.documentElement.dataset.ready = '1'
  }, [details])

  async function choose() {
    if (choosing || answered.current || !details) return
    setChoosing(true)
    setMessage('')
    let selected
    try {
      selected = await api.choose()
      if (selected) setFolder(selected)
    } catch {
      setMessage('无法打开目录选择窗口。')
    } finally {
      flushSync(() => setChoosing(false))
      byId(selected || folder ? 'send' : 'choose').focus()
    }
  }
  function matches() {
    return (
      !!details?.cached && byId('username').value.trim() === details.username && Number(byId('port').value) === details.port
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
      if (!folder) return error('请先选择共享目录。', 'choose')
      return finish({ method: 'shared' })
    }
    const username = byId('username').value.trim()
    const port = byId('port').value.trim()
    const password = byId('password').value
    if (!username || /[\x00-\x1f]/.test(username)) return error('请输入远端用户名。', 'username')
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
      return error('端口应为 1 到 65535。', 'port')
    }
    const match = matches()
    if (!password && !match) return error('请输入 SFTP 密码。', 'password')
    finish({
      method: 'sftp',
      username,
      port: Number(port),
      password,
      directory: byId('directory').value,
      remember: match !== reusable ? match && details.canRemember : byId('remember').checked
    })
  }

  return (
    <form id="form" onSubmit={submit} onInput={onInput} noValidate autoComplete="off">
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
          <div className="fields">
            <label>
              远端用户名
              <input
                id="username"
                key={!!details}
                defaultValue={details?.username}
                spellCheck="false"
                autoCapitalize="off"
                placeholder="账户名"
                required
              />
            </label>
            <label>
              端口
              <input id="port" key={!!details} defaultValue={details?.port} inputMode="numeric" maxLength="5" required />
            </label>
            <label>
              保存到
              <select id="directory" key={!!details} defaultValue={details?.directory}>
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
              key={reusable}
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
              <button id="choose" onClick={choose} disabled={choosing} type="button">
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
        <button type="submit" id="send" disabled={!details || answered.current || choosing || (!direct && !folder)}>
          发送
        </button>
      </footer>
    </form>
  )
}
