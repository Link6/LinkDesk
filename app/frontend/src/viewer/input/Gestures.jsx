export function Gestures({ macHost, prefs, actions, update }) {
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={prefs.gestureEnabled}
          onChange={(event) => update({ gestureEnabled: event.target.checked })}
        />
        启用三指滑动
      </label>
      {Object.entries({ left: '← 向左', right: '→ 向右', up: '↑ 向上', down: '↓ 向下' }).map(([id, label]) => (
        <div className="it-line" key={id}>
          <span>{label}</span>
          <select
            aria-label={label}
            value={prefs.gestures[id]}
            onChange={(event) => update({ gestures: { ...prefs.gestures, [id]: event.target.value } })}
          >
            <option value="off">无操作</option>
            {Object.entries(actions).map(([key, [name]]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </div>
      ))}
      <div className="it-pad">在这里双指滚动触控板试用</div>
      <p>
        {macHost
          ? 'macOS 可能保留三指手势。可在上方区域双指滑动，向远端发送对应操作。'
          : '远程画面仅响应设备传来的三指触摸。Windows 接管三指手势时，可在上方区域使用触控板双指滑动。'}
      </p>
    </>
  )
}
