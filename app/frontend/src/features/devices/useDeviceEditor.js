// @ts-check
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { el } from '../../components/dialog.js'
import { address, sameHost } from '../../services/address.js'
import { invoke, macHost } from '../../services/desktop.js'
import { matches, NetworkError } from './deviceValidation.ts'
import { deviceDraft } from './deviceDraft.ts'

export function useDeviceEditor({ selected, state, confirmRemoval, reload, showSavedDevice }) {
  const form = useRef(null)
  const dialog = () => form.current.closest('dialog')
  const field = name => form.current.elements.namedItem(name)
  const opening = useRef(false)
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const [network, setNetwork] = useState(false)
  const [visible, reveal] = useState(false)
  const [typed, setTyped] = useState(false)
  const [endpoint, setEndpoint] = useState({
    host: selected.host || '',
    port: selected.port || 5900,
    username: selected.username || '',
    mode: selected.mode || 'ard'
  })
  const { mode } = endpoint
  const [backup, setBackup] = useState(
    selected.backupHost ? address({ host: selected.backupHost, port: selected.backupPort }) : ''
  )
  const [useBackup, setUseBackup] = useState(false)
  const [autoBackup, setAutoBackup] = useState(!!selected.autoBackup)
  const routeHint = useBackup ? '本次使用备用地址' : autoBackup ? '备用地址已启用' : ''
  const [options, setOptions] = useState(() => ({
    ...(state.scenes?.[selected.options?.scene] || state.scenes?.default),
    ...selected.options
  }))
  const existing = state.recent.some((item) => item.id === selected.id)
  const title = existing ? '编辑设备' : selected.host ? '连接设备' : '手动连接'

  const saved =
    !useBackup &&
    state.recent.find((record) => record.passwordSaved && record.id === selected.id && matches(record, endpoint))
  const available = !!state.passwordStorage && !useBackup
  const reuse = available && !!saved && !typed
  const placeholder = reuse ? '留空使用已保存的密码' : mode === 'vnc' ? '若 VNC 服务未设置密码，可留空' : '仅保存设备可留空'
  const passwordState = reuse
    ? '密码已加密保存'
    : useBackup
      ? '使用备用地址，仅本次有效'
      : !available
        ? '本机加密不可用，仅本次有效'
        : ''
  const revealLabel = visible ? '隐藏密码' : '显示密码'

  function resetPassword() {
    field('password').value = ''
    field('save-password').checked = false
    setTyped(false)
    reveal(false)
  }
  function changeEndpoint(event) {
    const { id, value } = event.target
    if (id === 'mode') {
      const port = field('port')
      if (value === 'rdp' && port.value === '5900') port.value = 3389
      if (value !== 'rdp' && port.value === '3389') port.value = 5900
    }
    resetPassword()
    setEndpoint({ host: field('host').value, port: field('port').value, username: field('username').value, mode: field('mode').value })
  }
  function changeOption(event) {
    const { id, value, checked, type } = event.target
    if (id === 'scene') return setOptions({ ...state.scenes[value], glass: options.glass })
    const key = id.replace('device-', '')
    const next = { ...options, [key]: type === 'checkbox' ? checked : value }
    if (key === 'mini' && checked) next.fullscreen = false
    if (key === 'fullscreen' && checked) next.mini = false
    setOptions(next)
  }
  function resetOptions() {
    flushSync(() => {
      setNetwork(false)
      setOptions(state.scenes.default)
    })
    field('scene').focus()
  }

  function readDraft() {
    // Read uncontrolled text fields once so native autofill is included.
    return deviceDraft({
      host: field('host').value, port: field('port').value, mode: field('mode').value,
      username: field('username').value, alias: field('alias').value,
      wakeMac: field('wakeMac').value, backup: field('backup').value, useBackup, autoBackup
    }, macHost, options, state.scenes[options.scene])
  }

  async function submitDevice(saving, confirmed = false) {
    const confirmation = el('confirmation')
    if (opening.current || !dialog().open || (confirmation instanceof HTMLDialogElement && confirmation.open)) return
    setError('')
    // Save checks the same endpoint fields but deliberately skips the password,
    // whose required state belongs to the form's default submit (connect).
    for (const id of ['host', 'port', 'username']) if (!field(id).reportValidity()) return
    let device
    try {
      device = readDraft()
    } catch (error) {
      if (error instanceof NetworkError) {
        flushSync(() => setNetwork(true))
        field(error.field).focus()
      }
      setError(error instanceof Error ? error.message : String(error))
      return
    }
    const typed = !!field('password').value
    const backup = useBackup
    const savePassword = !!state.passwordStorage && typed && !backup && field('save-password').checked
    if (saving) {
      if (selected.id) device.id = selected.id
      if (selected.id && (!sameHost(device.host, selected.host) || selected.port !== device.port)) {
        device.manualAddress = true
      }
      const previous = state.recent.find((item) => item.id === selected.id)
      if (previous?.passwordSaved && !matches(previous, device)) {
        if (!confirmed) {
          reveal(false)
          const next = savePassword ? '将加密保存本次输入的新密码，尚未验证。' : '下次连接需重新输入。'
          confirmRemoval(
            '保存更改并清除旧密码？',
            '「' + previous.name + '」的连接地址、端口、账户或模式已更改。保存后将清除旧密码。' + next,
            '确认保存',
            () => submitDevice(true, true)
          )
          return
        }
        device.confirmPasswordReset = true
      }
      if (savePassword) {
        device.savePassword = true
        device.password = field('password').value
      }
    } else {
      const saved =
        !backup &&
        state.recent.find((record) => record.passwordSaved && record.id === selected.id && matches(record, device))
      if (saved || (selected.id && sameHost(device.host, selected.host) && selected.port === device.port))
        device.id = selected.id
      device.useBackup = backup
      device.password = field('password').value
      device.savePassword = savePassword
      device.useSavedPassword = !!state.passwordStorage && !typed && !!saved
    }
    opening.current = true
    setBusy(saving ? 'save' : 'connect')
    resetPassword()
    try {
      const request = invoke(saving ? 'saveDevice' : 'connect', device)
      delete device.password
      const result = await request
      dialog().close()
      const quick = el('quick-host')
      if (quick instanceof HTMLInputElement) quick.value = ''
      if (saving) showSavedDevice(result, device, typed)
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      opening.current = false
      flushSync(() => setBusy(null))
      if (dialog().open) field(saving ? 'save-device' : 'password').focus()
    }
  }
  function forgetPassword() {
    if (!saved) return
    confirmRemoval(
      '忘记此设备的密码？',
      '将删除「' + saved.name + '」在本机保存的密码，保留连接偏好。',
      '忘记密码',
      async () => {
        setError('')
        resetPassword()
        try {
          await invoke('forgetPassword', saved.id)
          await reload()
          if (dialog().open) field('password').focus()
        } catch (error) {
          setError(error instanceof Error ? error.message : String(error))
        }
      }
    )
  }

  const fields = {
    selected, mode, endpoint, changeEndpoint, visible, reveal, reuse, placeholder, typed, setTyped,
    resetPassword, revealLabel, available, saved, passwordState, forgetPassword, routeHint, backup
  }
  return {
    form, opening, busy, error, network, setNetwork, options, changeOption, resetOptions, resetPassword, submitDevice, title,
    mode, backup, setBackup, useBackup, setUseBackup, autoBackup, setAutoBackup, fields
  }
}
