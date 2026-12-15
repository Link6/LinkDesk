export const labels = { near: '附近设备', recent: '最近使用', favorites: '我的收藏' }
export const modes = { ard: 'Mac 屏幕共享', 'ard-high-performance': 'Mac 高性能', vnc: 'VNC', rdp: 'Windows RDP' }
export const states = {
  connecting: '连接中',
  connected: '已连接',
  waiting: '等待开始',
  failed: '连接失败',
  reconnecting: '正在重连',
  disconnected: '已断开',
  error: '连接失败'
}

export function statusOf(session) {
  return states[session.status] || session.status || '已打开'
}
