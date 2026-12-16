const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

export function formatSize(bytes) {
  let unit = 0
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024
    unit++
  }
  return decimal.format(bytes) + ' ' + units[unit]
}
