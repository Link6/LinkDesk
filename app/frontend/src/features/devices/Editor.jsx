import { closeDialog } from '../../components/dialog.js'
import { useDesktop } from '../../hooks/useDesktop.js'
import { DeviceForm } from './DeviceForm.jsx'
import { useDeviceEditor } from './useDeviceEditor.js'
import { DisplayOptions } from './DisplayOptions.jsx'
import { NetworkOptions } from './NetworkOptions.jsx'

export function Editor(props) {
  const { ariaKey, macHost } = useDesktop()
  const { selected } = props
  const {
    form, opening, busy, error, network, setNetwork, options, changeOption, resetOptions, resetPassword, submitDevice, title,
    mode, backup, setBackup, useBackup, setUseBackup, autoBackup, setAutoBackup, fields
  } = useDeviceEditor(props)
  return (
    <dialog
      ref={props.ref}
      id="editor"
      onCancel={(event) => {
        if (opening.current) event.preventDefault()
      }}
      onClose={resetPassword}
      aria-labelledby="title"
    >
      <form
        id="connection"
        ref={form}
        onSubmit={(event) => {
          event.preventDefault()
          void submitDevice(false)
        }}
      >
        <header>
          <h2 id="title">{title}</h2>
          <button
            type="button"
            className="icon-button close"
            onClick={closeDialog}
            id="cancel"
            disabled={!!busy}
            aria-label="关闭"
          >
            <svg className="icon">
              <use href="#x" />
            </svg>
          </button>
        </header>
        <fieldset id="fields" disabled={!!busy}>
          <DeviceForm {...fields} />
          <section className="device-options" aria-label="设备偏好">
            <div className="switcher">
              <button
                type="button"
                id="show-display"
                aria-pressed={!network}
                onClick={() => setNetwork(false)}
                aria-controls="display-panel"
              >
                使用偏好
              </button>
              <button
                type="button"
                id="show-network"
                aria-pressed={network}
                onClick={() => setNetwork(true)}
                aria-controls="network-panel"
              >
                网络与唤醒
              </button>
            </div>
            <DisplayOptions {...{ network, mode, options, changeOption, macHost }} />
            <NetworkOptions
              {...{ network, backup, setBackup, useBackup, setUseBackup, autoBackup, setAutoBackup, resetPassword }}
              wakeMac={selected.wakeMac}
            />
          </section>
        </fieldset>
        <p id="error" role="alert">
          {error}
        </p>
        <footer>
          <button type="button" className="link" id="reset-options" onClick={resetOptions} disabled={!!busy}>
            恢复默认偏好
          </button>
          <button
            type="button"
            id="save-device"
            disabled={!!busy}
            onClick={() => submitDevice(true)}
            title={macHost ? '仅保存设备，不连接 (⌘S)' : '仅保存设备，不连接 (Ctrl+S)'}
            aria-keyshortcuts={ariaKey + '+S'}
          >
            <svg className="icon">
              <use href="#save" />
            </svg>
            <span>{busy === 'save' ? '保存中…' : '保存'}</span>
          </button>
          <button type="submit" className="primary" id="submit" disabled={!!busy}>
            {busy === 'connect' ? '正在建立会话…' : '打开远程桌面'}
            <svg className="icon">
              <use href="#arrow" />
            </svg>
          </button>
        </footer>
      </form>
    </dialog>
  )
}
