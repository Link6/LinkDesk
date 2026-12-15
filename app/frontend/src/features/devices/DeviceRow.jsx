import { PingButton } from '../../components/PingButton.jsx'
import { address } from '../../services/address.js'
import { useDesktop, useWake } from '../../hooks/useDesktop.js'
import { modes } from './labels.js'

export function DeviceRow({ item, nearby, state, readings, notice, edit, confirm }) {
  const { invoke } = useDesktop()
  const { wake, waking } = useWake(notice)
  const saved = nearby ? state.recent.find((record) => record.id === item.id) : item
  const device = saved?.manualAddress ? saved : { ...saved, ...item, name: saved?.name || item.name }
  const connection = saved?.lastConnected
    ? ' · 曾连接成功'
    : saved?.lastSaved && !saved.lastUsed
      ? ' · 已保存，未连接'
      : ' · 尚未确认连接'
  const source = saved?.manualAddress ? ' · 手动地址' : ''
  const last = saved?.lastUsed ? ' · 上次打开 ' + new Date(saved.lastUsed).toLocaleString() : ''
  const success = saved?.lastConnected ? ' · 上次连接成功 ' + new Date(saved.lastConnected).toLocaleString() : ''
  const edited = saved?.lastSaved ? ' · 上次保存 ' + new Date(saved.lastSaved).toLocaleString() : ''
  const title = device.name + ' · ' + address(device) + edited + last + success
  const session = state.sessions.find((item) => item.id === device.id)
  const favorite = saved?.favorite ? '取消收藏' : '收藏'
  const wakeTitle = '网络唤醒 ' + device.name
  function forget() {
    const detail = saved.passwordSaved ? '，并删除本机保存的密码' : ''
    confirm(
      '移除设备记录？',
      '将从最近使用和收藏中移除「' + saved.name + '」' + detail + '。远端设备不受影响。',
      '移除记录',
      () => invoke('forget', saved.id).catch((error) => notice(error.message))
    )
  }
  return (
    <article className="device" data-device={device.id}>
      <button className="row" title={title} onClick={() => edit(device)}>
        <span className="device-icon">
          <svg className="icon">
            <use href="#screen" />
          </svg>
        </span>
        <span className="identity">
          <strong>{device.name}</strong>
          <small>{address(device) + (nearby ? source : connection)}</small>
        </span>
        <span className="meta">{modes[device.mode] || '屏幕共享'}</span>
        <span className="open">
          {session ? '返回' : saved ? '编辑 / 连接' : '连接'}
          <svg className="icon">
            <use href="#arrow" />
          </svg>
        </span>
      </button>
      <PingButton device={session?.ping ? session : device} readings={readings} hidden={nearby} />
      <button
        className="icon-button wake-device"
        hidden={!saved?.wakeMac}
        title={wakeTitle}
        aria-label={wakeTitle}
        disabled={waking}
        onClick={() => wake(saved.wakeMac)}
      >
        <svg className="icon">
          <use href="#reload" />
        </svg>
      </button>
      <button
        className="icon-button favorite"
        hidden={!saved}
        title={favorite}
        aria-label={favorite + ' ' + device.name}
        aria-pressed={saved?.favorite}
        onClick={() => invoke('favorite', saved.id).catch((error) => notice(error.message))}
      >
        <svg className="icon">
          <use href="#star" />
        </svg>
      </button>
      <button
        className="icon-button forget"
        hidden={nearby || !!session}
        title="移除记录"
        aria-label={'移除记录 ' + device.name}
        onClick={forget}
      >
        <svg className="icon">
          <use href="#trash" />
        </svg>
      </button>
    </article>
  )
}
