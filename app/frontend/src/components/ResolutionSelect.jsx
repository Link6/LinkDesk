const label = size => size.replace('x', '×')

export function ResolutionSelect({ options = [], recommended, value = 'auto', ...props }) {
  const unavailable = value !== 'auto' && !options.includes(value)
  return (
    <select {...props} value={value}>
      <option value="auto">{recommended ? `推荐 · ${label(recommended)}` : '自动推荐'}</option>
      {options.map(size => <option key={size} value={size}>{label(size)}</option>)}
      {unavailable && <option value={value} disabled>{label(value)}（暂用推荐）</option>}
    </select>
  )
}
