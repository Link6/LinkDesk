// @ts-check
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { deviceOptions, mergeOptions, unchangedOptions } from '../../../../shared/device-options.cjs'
import { address } from '../../services/address.js'
import { errorMessage } from '../../services/client.ts'
import { useDesktop } from '../../hooks/useDesktop.js'
import { matches, NetworkError } from './deviceValidation.ts'
import { deviceDraft, planSubmission } from './deviceDraft.ts'

export function useDeviceEditor({ selected, state, confirmRemoval, confirmationDialog, quickHost, reload, showSavedDevice }) {
  const { invoke, macHost } = useDesktop()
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
  const [options, setOptions] = useState(() => deviceOptions(selected.options, state.preferences))
  // Keep untouched stored values even if they happen to match today's defaults.
  const retained = useRef(selected.options)
  const edited = useRef(new Set())
  const previous = state.recent.find((item) => item.id === selected.id)
  const title = previous ? '编辑设备' : selected.host ? '连接设备' : '手动连接'

  const saved = !useBackup && previous?.passwordSaved && matches(previous, endpoint) && previous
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
    const key = id.replace('device-', '')
    if (key === 'scene') {
      retained.current = undefined
      edited.current = new Set(['scene', ...['virtualDisplay', 'resolution'].filter(key => edited.current.has(key))])
      const { glass, virtualDisplay, resolution } = options
      return setOptions({ ...state.scenes[value], glass, virtualDisplay, resolution })
    }
    edited.current.add(key)
    const patch = { [key]: type === 'checkbox' ? checked : value }
    retained.current = unchangedOptions(retained.current, patch)
    const next = { ...options, ...patch }
    if (key === 'mini' && checked) next.fullscreen = false
    if (key === 'fullscreen' && checked) next.mini = false
    setOptions(next)
  }
  function resetOptions() {
    retained.current = undefined
    edited.current.clear()
    flushSync(() => {
      setNetwork(false)
      setOptions(state.scenes.default)
    })
    field('scene').focus()
  }

  function readDraft(saving) {
    // Read uncontrolled text fields once so native autofill is included.
    return deviceDraft({
      host: field('host').value, port: field('port').value, mode: field('mode').value,
      username: field('username').value, alias: field('alias').value,
      wakeMac: field('wakeMac').value, backup: field('backup').value, useBackup, autoBackup
    }, macHost, options, state.scenes[options.scene], saving ? undefined : edited.current)
  }

  async function submitDevice(saving, confirmed = false) {
    if (opening.current || !form.current || !dialog().open || confirmationDialog.current?.open) return
    setError('')
    // Save checks the same endpoint fields but deliberately skips the password,
    // whose required state belongs to the form's default submit (connect).
    for (const id of ['host', 'port', 'username']) if (!field(id).reportValidity()) return
    let draft
    try {
      draft = readDraft(saving)
    } catch (error) {
      if (error instanceof NetworkError) {
        flushSync(() => setNetwork(true))
        field(error.field).focus()
      }
      setError(errorMessage(error))
      return
    }
    const typed = !!field('password').value
    const plan = planSubmission(draft, {
      selected, previous, saving, confirmed, useBackup, typed,
      passwordStorage: !!state.passwordStorage, remember: field('save-password').checked
    })
    if (plan.action === 'confirm') {
      reveal(false)
      const next = plan.savePassword ? '将加密保存本次输入的新密码，尚未验证。' : '下次连接需重新输入。'
      confirmRemoval(
        '保存更改并清除旧密码？',
        '「' + plan.name + '」的连接地址、端口、账户或模式已更改。保存后将清除旧密码。' + next,
        '确认保存',
        () => submitDevice(true, true)
      )
      return
    }
    const { action, device } = plan
    if (retained.current && previous && previous.id === device.id && previous.mode === device.mode) {
      device.options = mergeOptions(retained.current, device.options)
    }
    opening.current = true
    setBusy(saving ? 'save' : 'connect')
    try {
      const request = invoke(action, saving && !device.savePassword ? device : {
        ...device, password: field('password').value
      })
      resetPassword()
      const result = await request
      if (!form.current) return
      dialog().close()
      quickHost.current.value = ''
      if (saving) showSavedDevice(result, device, typed)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      opening.current = false
      flushSync(() => setBusy(null))
      if (form.current && dialog().open) field(saving ? 'save-device' : 'password').focus()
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
          if (form.current && dialog().open) field('password').focus()
        } catch (error) {
          setError(errorMessage(error))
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
