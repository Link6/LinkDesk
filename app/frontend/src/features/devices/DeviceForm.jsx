export function DeviceForm({
  selected, mode, endpoint, changeEndpoint, visible, reveal, reuse, placeholder, typed, setTyped,
  resetPassword, revealLabel, available, saved, passwordState, forgetPassword, routeHint, backup
}) {
  return (
    <div className="connection-main">
      <label>
        连接模式
        <select id="mode" defaultValue={mode} onChange={changeEndpoint}>
          <option value="ard">Mac · 共享当前屏幕</option>
          <option value="ard-high-performance">Mac · 高性能虚拟屏幕</option>
          <option value="rdp">Windows · 远程桌面 (RDP)</option>
          <option value="vnc">通用 VNC</option>
        </select>
      </label>
      <div className="network">
        <label>
          主机名或 IP 地址
          <input
            required
            id="host"
            defaultValue={endpoint.host}
            onInputCapture={changeEndpoint}
            maxLength={253}
            autoCapitalize="none"
            spellCheck="false"
            autoComplete="off"
          />
        </label>
        <label>
          端口
          <input
            required
            id="port"
            defaultValue={endpoint.port}
            onInputCapture={changeEndpoint}
            type="number"
            min="1"
            max="65535"
          />
        </label>
      </div>
      <label>
        设备别名
        <input
          id="alias"
          defaultValue={selected.name !== selected.host ? selected.name || '' : ''}
          maxLength={200}
          placeholder="选填，方便下次识别"
          autoComplete="off"
          spellCheck="false"
        />
      </label>
      <label id="user-label" hidden={mode === 'vnc'}>
        远端账户名
        <input
          id="username"
          defaultValue={endpoint.username}
          onInputCapture={changeEndpoint}
          required={mode !== 'vnc'}
          autoComplete="off"
          spellCheck="false"
        />
      </label>
      <label htmlFor="password">远端密码</label>
      <div className="password">
        <input
          id="password"
          type={visible ? 'text' : 'password'}
          required={mode !== 'vnc' && !reuse}
          placeholder={placeholder}
          onInputCapture={(event) => (event.currentTarget.value ? setTyped(true) : resetPassword())}
          autoComplete="off"
          spellCheck="false"
          aria-describedby="password-state"
        />
        <button
          id="reveal"
          type="button"
          aria-label={revealLabel}
          aria-pressed={visible}
          title={revealLabel}
          disabled={!typed}
          onClick={() => reveal(!visible)}
          className="icon-button"
        >
          <svg className="icon">
            <use href="#eye" />
          </svg>
        </button>
      </div>
      <div className="password-actions">
        <label
          className="option"
          id="save-password-choice"
          title="单独保存设备时，密码会在本机加密保存，尚未通过远端验证。"
          hidden={!available || reuse}
        >
          <input
            id="save-password"
            key={String(available)}
            disabled={!typed || !available}
            type="checkbox"
            autoComplete="off"
          />
          <span id="save-password-caption">{saved ? '用新密码替换已保存的密码' : '在本机加密保存密码'}</span>
        </label>
        <span className="note" id="password-summary" hidden={available && !reuse}>
          <svg className="icon">
            <use href="#lock" />
          </svg>
          <span id="password-state">{passwordState}</span>
        </span>
        <button type="button" className="link" id="forget-password" hidden={!saved} onClick={forgetPassword}>
          忘记密码
        </button>
      </div>
      <p className="route-note" id="route-note" hidden={!routeHint}>
        {routeHint && routeHint + ' · ' + (backup.trim() || '待填写')}
      </p>
    </div>
  )
}
