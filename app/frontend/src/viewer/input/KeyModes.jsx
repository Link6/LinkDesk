import { useRef, useState } from 'react'
import { inputModOrder, inputKeyCodes } from '../../../../shared/input/shortcuts.js'
import { descriptions, inputKeyLabel } from './keys.js'

function Chord({ label, target }) {
  return (
    <div className="it-line it-chord">
      <strong>{label}</strong>
      {inputModOrder.map((mod) => {
        const code = target && mod === 'AltLeft' ? 'AltRight' : mod
        return (
          <label key={code}>
            <input type="checkbox" value={code} defaultChecked={code === (target ? 'MetaLeft' : 'ControlLeft')} />
            {inputKeyLabel(code, target)}
          </label>
        )
      })}
      <select aria-label={label + '按键'} defaultValue="KeyC">
        {inputKeyCodes.map((code) => (
          <option key={code} value={code}>
            {inputKeyLabel(code)}
          </option>
        ))}
      </select>
    </div>
  )
}

function BindingEditor({ bindings, update }) {
  const [name, setName] = useState('ControlLeft+KeyC')
  const builder = useRef(null)
  function chord(index) {
    const row = builder.current.querySelectorAll('.it-chord')[index]
    return [...Array.from(row.querySelectorAll('input:checked'), (input) => input.value), row.querySelector('select').value]
  }
  const duplicate = bindings.some((rule) => rule.from === name)
  const reserved = name === 'F11' ? 'F11 保留给全屏' : name === 'ControlLeft+AltLeft+F12' ? '保留给交还键盘' : ''
  const disabled = !!reserved || (!duplicate && bindings.length >= 64)
  const hint =
    reserved ||
    (disabled
      ? '已达到 64 条上限'
      : duplicate
        ? '本机按键已绑定'
        : !name.includes('+')
          ? '单键替换会改变正常输入'
          : '仅在远程画面生效')
  function add() {
    const from = chord(0).join('+')
    const next = bindings.filter((rule) => rule.from !== from)
    if (next.length < 64) void update({ bindings: [...next, { from, to: chord(1) }] })
  }
  return (
    <>
      <div className="it-edit" ref={builder} onChange={() => setName(chord(0).join('+'))}>
        <Chord label="本机" target={false} />
        <Chord label="远端" target />
        <div className="it-line">
          <span className="it-result">{hint}</span>
          <button type="button" className="it-primary" disabled={disabled} onClick={add}>
            {duplicate ? '替换规则' : '添加规则'}
          </button>
        </div>
      </div>
      {bindings.map((rule) => {
        const source = rule.from
          .split('+')
          .map((code) => inputKeyLabel(code))
          .join(' + ')
        return (
          <div className="it-line" key={rule.from}>
            <span>{source + '  →  ' + rule.to.map((code) => inputKeyLabel(code, true)).join(' + ')}</span>
            <button
              type="button"
              className="it-min"
              title={'移除' + source}
              aria-label={'移除' + source}
              onClick={() => update({ bindings: bindings.filter((item) => item !== rule) })}
            >
              移除
            </button>
          </div>
        )
      })}
    </>
  )
}

export function KeyModes({ macHost, isMac, mode, bindings, update, more }) {
  if (macHost)
    return (
      <>
        <strong>{isMac ? 'Mac 原生键位' : 'Mac 按键转换'}</strong>
        <p>
          {isMac
            ? '连接 Mac 时，⌘、⌥ 和 Control 保持原样。可直接用 ⌘C 复制、⌘V 粘贴。'
            : '控制非 Mac 设备时，默认将 ⌘C、⌘V、⌘Z 等常用组合转换为 Ctrl 组合。单独按 ⌘ 可打开 Windows 开始菜单。'}
        </p>
        <p>若 macOS 优先处理了切换应用等组合键，可用「常用」或屏幕键盘发送到远端。</p>
        {!isMac && (
          <div className="it-line">
            <button type="button" className="it-primary" onClick={more}>
              打开会话选项
            </button>
            <span className="it-result">在「Mac 按键转换」中查看或切换状态</span>
          </div>
        )}
      </>
    )
  return (
    <>
      <div className="it-gallery">
        {Object.entries({ office: '办公', native: '原生', developer: '编程', custom: '自定义' }).map(([id, label]) => (
          <button type="button" key={id} data-mode={id} aria-pressed={id === mode} onClick={() => update({ mode: id })}>
            {label}
          </button>
        ))}
      </div>
      <p>{descriptions[mode]}</p>
      <p>
        点击远程画面接管 Windows 系统键，Ctrl + Alt + F12 交还本机。轻按 Caps Lock 切换输入法，长按半秒开启大写，再轻按关闭。
      </p>
      {mode === 'custom' ? (
        <BindingEditor key={JSON.stringify(bindings)} bindings={bindings} update={update} />
      ) : (
        mode !== 'native' && <p>左 Alt 和 Win 对应 ⌘，右 Alt 对应 ⌥。</p>
      )}
    </>
  )
}
