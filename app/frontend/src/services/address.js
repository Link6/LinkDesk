export function address({ host, port }) {
  return (host.includes(':') ? '[' + host + ']' : host) + ':' + port
}

export function sameHost(a, b) {
  const normalize = (host) =>
    host
      .trim()
      .replace(/^\[(.*)\]$/, '$1')
      .toLowerCase()
  return normalize(a) === normalize(b)
}

export function currentAddress(record, state) {
  if (record.passwordSaved || record.manualAddress) return record
  const nearby = state.devices.find((device) => device.id === record.id)
  return nearby ? { ...record, host: nearby.host, port: nearby.port } : record
}

// Keep a bare IPv6 address intact. An explicit IPv6 port requires [address]:port.
export function parseAddress(value, state) {
  if (!value) return {}
  const match = /^(\[[^\]]+\]|[^:\[\]]+)(?::(\d+))?$/.exec(value)
  const host = (match?.[1] ?? value).replace(/^\[(.*)\]$/, '$1')
  const port = match?.[2] ? Number(match[2]) : undefined
  const ipv6 = !match || value.startsWith('[')
  if (!host || host.length > 253 || /[\s/\\?#@\[\]]/.test(host) || (ipv6 && !URL.canParse('http://[' + host + ']'))) {
    throw Error('请填写主机名或 IP 地址。带端口的 IPv6 地址请使用 [地址]:端口。')
  }
  if (port !== undefined && !(port >= 1 && port <= 65535)) throw Error('端口范围为 1 至 65535。')
  if (!state) return { host, port }
  const matches = (item) => sameHost(item.host, host) && (port === undefined || item.port === port)
  const saved =
    state.recent.map((record) => currentAddress(record, state)).find(matches) ||
    state.devices.find(
      (item) => matches(item) && !state.recent.some((record) => record.manualAddress && record.id === item.id)
    )
  return saved || { host, port, mode: port === 3389 ? 'rdp' : 'ard' }
}
