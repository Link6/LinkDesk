import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'

export function mountKeyboard(panel, { isMac, physical, send, close }) {
  const renderer = createRoot(panel)
  let disposed = false
  const selected = new Set()
  const option = isMac ? 'AltRight' : 'AltLeft'
  const command = isMac ? 'MetaLeft' : 'ControlLeft'
  let translate = (codes) => codes
  /** @type {[string, string[]][]} */
  const platformCombos = isMac
    ? [
        ['截取区域', ['MetaLeft', 'ShiftLeft', 'Digit4']],
        ['强制退出菜单', ['MetaLeft', option, 'Escape']],
        ['锁屏', ['ControlLeft', 'MetaLeft', 'KeyQ']]
      ]
    : [
        ['开始菜单', ['MetaLeft']],
        ['Ctrl+Alt+Del', ['ControlLeft', 'AltLeft', 'Delete']],
        ['锁屏', ['MetaLeft', 'KeyL']]
      ]
  /** @type {[string, string[]][]} */
  let combos = [
    ['复制', [command, 'KeyC']],
    ['粘贴', [command, 'KeyV']],
    ['切换应用', [isMac ? 'MetaLeft' : 'AltLeft', 'Tab']],
    ['搜索', ['MetaLeft', isMac ? 'Space' : 'KeyS']],
    ['切换输入法', [isMac ? 'ControlLeft' : 'MetaLeft', 'Space']],
    ...platformCombos
  ]

  // Each entry holds the keyboard code, label, relative width, and optional
  // shifted label. The gateway maps left Alt on a PC to Command, so the
  // Mac layout uses right Alt for Option.
  const letters = (row) => [...row].map((letter) => ['Key' + letter, letter.toLowerCase(), 1, letter])
  const modifiers = isMac
    ? [
        ['ControlLeft', 'Ctrl', 1.3],
        [option, 'Option', 1.6],
        ['MetaLeft', 'Cmd', 1.5]
      ]
    : [
        ['ControlLeft', 'Ctrl', 1.3],
        ['MetaLeft', 'Win', 1.3],
        [option, 'Alt', 1.3]
      ]
  const rightModifiers = isMac
    ? [
        ['MetaRight', 'Cmd', 1.5],
        ['ControlRight', 'Ctrl', 1.3]
      ]
    : [
        ['AltRight', 'AltGr', 1.3],
        ['ControlRight', 'Ctrl', 1.3]
      ]
  const rows = [
    [
      ['Escape', 'Esc', 1.4],
      ...Array.from({ length: 12 }, (_, i) => ['F' + (i + 1), 'F' + (i + 1)]),
      ['Insert', 'Ins', 1.3],
      ['Delete', 'Del', 1.3]
    ],
    [
      ['Backquote', '`', 1, '~'],
      ...[...'1234567890'].map((n, i) => ['Digit' + n, n, 1, '!@#$%^&*()'[i]]),
      ['Minus', '-', 1, '_'],
      ['Equal', '=', 1, '+'],
      ['Backspace', '退格', 2],
      ['Home', 'Home', 1.2]
    ],
    [
      ['Tab', 'Tab', 1.5],
      ...letters('QWERTYUIOP'),
      ['BracketLeft', '[', 1, '{'],
      ['BracketRight', ']', 1, '}'],
      ['Backslash', '\\', 1.5, '|'],
      ['PageUp', 'PgUp', 1.2]
    ],
    [
      ['CapsLock', '大写', 1.8],
      ...letters('ASDFGHJKL'),
      ['Semicolon', ';', 1, ':'],
      ['Quote', "'", 1, '"'],
      ['Enter', 'Enter', 2.3],
      ['PageDown', 'PgDn', 1.2]
    ],
    [
      ['ShiftLeft', 'Shift', 2.2],
      ...letters('ZXCVBNM'),
      ['Comma', ',', 1, '<'],
      ['Period', '.', 1, '>'],
      ['Slash', '/', 1, '?'],
      ['ShiftRight', 'Shift', 1.8],
      ['ArrowUp', '↑', 1.2],
      ['End', 'End', 1.2]
    ],
    [
      ...modifiers,
      ['Space', '空格', isMac ? 6 : 7],
      ...rightModifiers,
      ['ArrowLeft', '←', 1.2],
      ['ArrowDown', '↓', 1.2],
      ['ArrowRight', '→', 1.2]
    ]
  ]
  const labels = new Map(rows.flat().map(([code, label]) => [code, label]))

  function update(error) {
    if (disposed) return
    const shift = selected.has('ShiftLeft') || selected.has('ShiftRight')
    const caps = uppercase()
    const status =
      error || (selected.size ? [...selected].map((code) => labels.get(code)).join(' + ') : '点击修饰键，再按下一键发送组合')
    flushSync(() =>
      renderer.render(
        <section
          className="kb-box"
          aria-label="远端屏幕键盘"
          onMouseDown={(event) => event.preventDefault()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <div className="kb-head">
            <span className="kb-title">屏幕键盘</span>
            <span className="kb-status" role="status">
              {status}
            </span>
            <button type="button" className="kb-clear" disabled={!selected.size} onClick={reset}>
              清空组合
            </button>
            <button
              type="button"
              className="kb-close"
              aria-label="收起屏幕键盘"
              onClick={() => {
                reset()
                close()
              }}
            >
              ×
            </button>
          </div>
          <div className="kb-combos" hidden={!combos.length}>
            {combos.map(([label, codes]) => (
              <button
                type="button"
                key={label}
                className="kb-combo"
                data-combo={codes.join(' ')}
                title={comboTitle(codes)}
                onClick={() => submit([...codes])}
              >
                {label}
              </button>
            ))}
          </div>
          {rows.map((keys, index) => (
            <div key={index} className="kb-row">
              {keys.map(([code, label, width = 1, upper]) => {
                const modifier = /^(Control|Shift|Alt|Meta|CapsLock)/.test(code)
                const css = upper ? 'kb-key' : code.startsWith('Arrow') ? 'kb-arrow' : 'kb-nav'
                const letter = code.startsWith('Key')
                const language = physical && code === 'CapsLock'
                const pressed = language ? physical.locked() : modifier ? selected.has(code) : undefined
                return (
                  <button
                    type="button"
                    key={code}
                    className={css}
                    data-code={code}
                    style={{ flexGrow: width }}
                    aria-pressed={pressed}
                    data-alt={!letter && upper ? (shift ? label : upper) : undefined}
                    {...(language ? languageKey : { onClick: () => (modifier ? toggle(code) : typeKey(code)) })}
                  >
                    {language ? '中/英' : upper && (letter ? caps : shift) ? upper : label}
                  </button>
                )
              })}
            </div>
          ))}
        </section>
      )
    )
  }
  const languageKey = physical && {
    title: '轻按切换输入法，长按半秒切换大写',
    onPointerDown(event) {
      if (event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      physical.handleCaps({ code: 'CapsLock', type: 'keydown' })
    },
    onPointerUp(event) {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) physical.handleCaps({ code: 'CapsLock', type: 'keyup' })
    },
    onPointerCancel: physical.cancelCaps,
    onClick(event) {
      if (!event.detail) {
        physical.handleCaps({ code: 'CapsLock', type: 'keydown' })
        physical.handleCaps({ code: 'CapsLock', type: 'keyup' })
      }
    }
  }
  function comboTitle(codes) {
    return codes
      .map((code) =>
        code
          .replace(
            /^(Meta|Control|Alt|Shift)(Left|Right)$/,
            (_, name) =>
              ({ Meta: isMac ? 'Cmd' : 'Win', Control: 'Ctrl', Alt: isMac ? 'Option' : 'Alt', Shift: 'Shift' })[name]
          )
          .replace(/^(Key|Digit)/, '')
      )
      .join(' + ')
  }
  function reset() {
    selected.clear()
    update()
  }
  function toggle(code) {
    if (!selected.delete(code)) selected.add(code)
    update()
  }
  // VNC ignores CapsLock itself. Apply the panel's case switch locally,
  // leaving shortcuts such as Cmd+Z and Ctrl+C untouched.
  function localCaps() {
    return (
      (physical?.locked() ?? selected.has('CapsLock')) && ![...selected].some((code) => /^(Control|Meta|Alt)/.test(code))
    )
  }
  function uppercase() {
    return localCaps() !== (selected.has('ShiftLeft') || selected.has('ShiftRight'))
  }
  function typeKey(code) {
    let codes = [...selected].filter((key) => key !== 'CapsLock')
    if (code.startsWith('Key') && localCaps()) {
      codes = codes.filter((key) => !key.startsWith('Shift'))
      if (uppercase()) codes.push('ShiftLeft')
    }
    submit(translate([...codes, code]))
  }
  function submit(codes) {
    const caps = selected.has('CapsLock')
    selected.clear()
    if (caps) selected.add('CapsLock')
    update(send(codes) ? '' : '暂时无法输入，请先返回远程桌面')
  }

  function setCombos(items) {
    combos = items
    update()
  }
  physical?.watchCaps(() => update())
  update()
  return {
    reset,
    dispose() {
      disposed = true
      physical?.watchCaps(null)
      renderer.unmount()
    },
    setCombos,
    setTranslate(fn) {
      translate = fn
    }
  }
}
