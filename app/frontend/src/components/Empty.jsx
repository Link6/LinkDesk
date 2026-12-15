import { Illustration } from './Artwork.jsx'

export function Empty({ hidden, filtered, tab, choose, macHost, showGuide }) {
  const fallback = {
    near: [
      '尚未发现设备',
      macHost
        ? '请允许 LinkDesk 访问本地网络，并确认远端 Mac 已在同一局域网开启「屏幕共享」。也可输入地址直接连接。'
        : '请确认两台设备在同一局域网，并在 Mac 的「系统设置 → 通用 → 共享」中打开「屏幕共享」。',
      '查看连接指南'
    ],
    recent: ['暂无设备记录', '保存的设备和打开过远程窗口的设备会显示在这里。', '查找附近设备'],
    favorites: ['还没有收藏设备', '在「最近使用」中点击星标，即可收藏常用设备。', '查看最近使用']
  }
  const [title, hint, action] = filtered ? ['没有匹配的设备', '试试其他名称或地址。', '清除搜索'] : fallback[tab]
  function act() {
    if (filtered) choose(tab)
    else if (tab === 'near') showGuide()
    else choose(tab === 'recent' ? 'near' : 'recent')
  }

  return (
    <section id="empty" hidden={hidden}>
      <Illustration />
      <h3 id="empty-title">{title}</h3>
      <p id="hint">{hint}</p>
      <button className="link" id="empty-action" onClick={act}>
        {action}
      </button>
    </section>
  )
}
