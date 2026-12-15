import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { normalizeInput, inputActions, swipeDirection, submitInputText, installInputSwipes } from '../../../shared/input/input-tools.js'
import { descriptions } from './input/keys.js'
import { QuickActions } from './input/QuickActions.jsx'
import { KeyModes } from './input/KeyModes.jsx'
import { Gestures } from './input/Gestures.jsx'

export function mountInputTools(
  root,
  {
    isMac,
    macHost = false,
    supportsMapping,
    mapper,
    keyboard,
    send,
    focusSurface,
    notice,
    sendText,
    active,
    surface,
    preferences,
    save,
    smart: initialSmart = true,
    onOpen,
    onVisible,
    more,
    onDraft,
    setMapping
  }
) {
  const doc = root.ownerDocument
  const win = doc.defaultView
  const get = (id) => root.getElementById(id)
  const lifecycle = new win.AbortController()
  const { signal } = lifecycle
  const actions = inputActions(isMac)
  let prefs = normalizeInput(preferences, isMac)
  let smart = initialSmart,
    composing = false,
    busy = false,
    lastMode

  const launcher = get('input-tools')
  const panel = get('input-panel')
  const held = get('input-held')
  const renderer = createRoot(panel)
  const tabs = { quick: '常用', text: '文字', ...(macHost || supportsMapping ? { mode: '键位' } : {}), gestures: '手势' }
  let current = 'quick',
    edit = false,
    retired = false,
    hadDraft = false
  let message = sendText ? '' : '此会话暂不支持文字发送'
  let draft
  function release() {
    close()
    mapper.reset()
    keyboard.reset()
    surface()?.blur()
    focusSurface()
    notice('已释放远程按键')
  }
  function render() {
    if (signal.aborted) return
    const count = draft?.value.length || 0
    const disabled = busy || composing || !count
    flushSync(() =>
      renderer.render(
        <>
          <div className="it-line it-head">
            <strong>输入工具</strong>
            <button type="button" id="input-release" onClick={release}>
              释放按键
            </button>
            <button
              type="button"
              className="it-close"
              title="关闭输入工具"
              aria-label="关闭输入工具"
              onClick={() => close(true)}
            >
              ×
            </button>
          </div>
          <div className="it-line it-tabs">
            {Object.entries(tabs).map(([id, title]) => (
              <button
                key={id}
                type="button"
                id={'input-tab-' + id}
                aria-controls={'input-page-' + id}
                aria-pressed={current === id}
                onClick={() => showPage(id)}
              >
                {title}
              </button>
            ))}
          </div>
          <div id="input-page-quick" hidden={current !== 'quick'}>
            <QuickActions
              {...{ prefs, actions, isMac, edit, invoke, update }}
              toggle={() => {
                edit = !edit
                render()
              }}
            />
          </div>
          <div id="input-page-text" hidden={current !== 'text'}>
            <textarea
              id="input-draft"
              spellCheck={false}
              maxLength={65536}
              placeholder="使用本地输入法选词，可输入多行文字…"
              aria-label="本地文字草稿"
              readOnly={busy}
            />
            <div className="it-line">
              <span className="it-result">{count + ' / 65536'}</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  draft.value = ''
                  draft.focus()
                  refreshText()
                }}
              >
                清空
              </button>
              <button
                type="button"
                className="it-primary"
                id="input-submit"
                disabled={disabled || !sendText || retired}
                onClick={submitDraft}
              >
                {busy ? '正在确认…' : '发送文字'}
              </button>
            </div>
            <p className="it-feedback" role="status">
              {message}
            </p>
            <p>
              {'请先将远端光标放在输入处。按 ' +
                (macHost ? '⌘ + Enter' : 'Ctrl + Enter') +
                ' 发送，会更新远端剪贴板。草稿仅保留在本次窗口中。'}
            </p>
          </div>
          {tabs.mode && (
            <div id="input-page-mode" hidden={current !== 'mode'}>
              <KeyModes
                {...{ macHost, isMac, update }}
                mode={mode()}
                bindings={prefs.bindings}
                more={more}
              />
            </div>
          )}
          <div id="input-page-gestures" hidden={current !== 'gestures'}>
            <Gestures {...{ macHost, prefs, actions, update }} />
          </div>
        </>
      )
    )
  }
  function showPage(id) {
    current = id
    render()
    panel.scrollTop = 0
    if (id === 'text') draft.focus()
  }
  function show(visible) {
    panel.hidden = !visible
    onVisible?.(visible)
  }
  function close(restore = false) {
    if (panel.hidden) return
    show(false)
    if (restore) focusSurface()
  }
  function open(id = current) {
    if (!active()) return
    onOpen?.()
    show(true)
    showPage(Object.hasOwn(tabs, id) ? id : 'quick')
    if (current !== 'text') get('input-tab-' + current).focus({ preventScroll: true })
  }
  panel.addEventListener('keydown', (event) => {
    event.stopPropagation()
    if (event.code === 'Escape' && !event.isComposing && !composing) {
      event.preventDefault()
      close(true)
    }
  }, { signal })
  panel.addEventListener('keyup', (event) => event.stopPropagation(), { signal })
  doc.addEventListener(
    'pointerdown',
    (event) => {
      if (panel.hidden) return
      const path = event.composedPath()
      if (!path.includes(panel) && !path.includes(launcher)) close()
    },
    { capture: true, signal }
  )

  function mode() {
    if (macHost || !supportsMapping || !smart) return 'native'
    return prefs.mode === 'native' ? 'office' : prefs.mode
  }
  function apply() {
    const selected = mode()
    if (lastMode !== selected) {
      mapper.configure(selected, prefs.bindings)
      keyboard.reset()
      lastMode = selected
    }
    if (supportsMapping) {
      const label = { native: '原生 Ctrl', developer: '编程键位', custom: '自定义键位', office: 'Ctrl → ⌘' }[selected]
      setMapping?.(label, descriptions[selected] + ' 绿色图标表示已接管系统键。Ctrl + Alt + F12 交还 Windows。')
    }
    keyboard.setTranslate((codes) => mapper.translate(codes))
  }
  function replacePreferences(next) {
    const previous = prefs
    prefs = normalizeInput(next, isMac)
    if (JSON.stringify(previous.bindings) !== JSON.stringify(prefs.bindings)) lastMode = undefined
    apply()
    keyboard.setCombos(prefs.quick.map((id) => actions[id]))
    render()
  }
  async function update(patch) {
    if (patch.mode) smart = patch.mode !== 'native'
    // A Mac uses the gateway's Command translator. Editing gestures or quick
    // actions should not also write a new Windows keyboard mode.
    replacePreferences({ ...prefs, mode: macHost ? prefs.mode : mode(), ...patch })
    try {
      const result = await save?.(prefs)
      if (result?.error) notice(result.error)
    } catch {
      notice('当前设置已应用，无法保存到设备')
    }
  }
  function invoke(id) {
    if (!active() || !Object.hasOwn(actions, id)) return
    close(true)
    keyboard.reset()
    if (!send(actions[id][1])) notice('请先返回远程桌面')
  }

  replacePreferences(prefs)
  draft = get('input-draft')
  // IME events, captured key edges and wheel momentum use native listeners.
  // The draft stays in the textarea until the gateway confirms delivery.
  function refreshText(next = '') {
    if (hadDraft !== !!draft.value) {
      hadDraft = !!draft.value
      onDraft?.(hadDraft)
    }
    message = next
    render()
  }
  async function submitDraft() {
    if (get('input-submit').disabled || composing || busy || !active()) return
    busy = true
    const text = draft.value
    refreshText()
    const result = await submitInputText(text, sendText)
    if (signal.aborted) return
    busy = false
    if (result.ok) {
      if (draft.value === text) draft.value = ''
      refreshText('已发送')
    } else refreshText(result.error)
    if (!panel.hidden && current === 'text') draft.focus()
  }
  draft.addEventListener('compositionstart', () => {
    composing = true
    refreshText()
  }, { signal })
  draft.addEventListener('compositionend', () => {
    composing = false
    refreshText()
  }, { signal })
  draft.addEventListener('input', () => refreshText(), { signal })
  draft.addEventListener('keydown', (event) => {
    const modifier = macHost ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey : event.ctrlKey
    if (modifier && event.code === 'Enter' && !composing && !event.isComposing && !event.repeat) {
      event.preventDefault()
      void submitDraft()
    }
  }, { signal })

  const pad = panel.querySelector('.it-pad')
  let wheelX = 0,
    wheelY = 0,
    wheelLast = 0
  pad.addEventListener('wheel', (event) => {
    if (event.ctrlKey || event.deltaMode !== 0) return
    event.preventDefault()
    if (event.timeStamp - wheelLast > 250) wheelX = wheelY = 0
    wheelLast = event.timeStamp
    const direction = swipeDirection((wheelX -= event.deltaX), (wheelY -= event.deltaY))
    if (direction && !event.momentum) invoke(prefs.gestures[direction])
  }, { signal, passive: false })
  installInputSwipes(
    win,
    surface,
    () => active() && prefs.gestureEnabled,
    (direction) => invoke(prefs.gestures[direction]),
    signal
  )

  let showing = '',
    timeout
  const altKeys = new Set()
  function displayModifiers(event) {
    if ((!event.isTrusted && !event.captured) || event.target !== surface()) return
    if (!event.altKey) altKeys.clear()
    else if (event.code === 'AltLeft' || event.code === 'AltRight') {
      if (event.type === 'keydown') altKeys.add(event.code)
      else altKeys.delete(event.code)
    }
    const alt = macHost
      ? ['⌥ Option']
      : isMac && altKeys.size
        ? [...altKeys].map((code) => (code === 'AltRight' || mode() === 'native' ? '⌥ Option' : '⌘ Command'))
        : ['Alt']
    const parts = [
      event.ctrlKey && 'Ctrl',
      event.shiftKey && 'Shift',
      ...(event.altKey ? alt : []),
      event.metaKey && (macHost || isMac ? '⌘ Command' : 'Win')
    ]
    const label = [...new Set(parts.filter(Boolean))].join('  +  ')
    if (label === showing) return
    showing = label
    clearTimeout(timeout)
    if (!label) held.hidden = true
    else
      timeout = setTimeout(() => {
        held.textContent = label
        held.hidden = false
      }, 200)
  }
  mapper.watchModifiers(displayModifiers)
  if (!supportsMapping) for (const type of ['keydown', 'keyup']) win.addEventListener(type, displayModifiers, { capture: true, signal })
  win.addEventListener(
    'blur',
    (event) => {
      if (event.target !== win && event.target !== surface()) return
      clearTimeout(timeout)
      showing = ''
      altKeys.clear()
      held.hidden = true
    },
    { capture: true, signal }
  )

  function sync(nextSmart, blocked, keyMode) {
    const previous = mode()
    smart = !!nextSmart
    if (Object.hasOwn(descriptions, keyMode)) prefs.mode = keyMode
    if (smart && prefs.mode === 'native') prefs.mode = 'office'
    if (blocked) close()
    apply()
    if (previous !== mode()) render()
  }
  return {
    open,
    close,
    sync,
    showDraft() {
      retired = true
      if (!draft.value) return
      onOpen?.()
      show(true)
      showPage('text')
    },
    dispose() {
      lifecycle.abort()
      clearTimeout(timeout)
      mapper.watchModifiers(null)
      renderer.unmount()
    },
    replacePreferences,
    isOpen: () => !panel.hidden,
    isEditing: () => !panel.hidden
  }
}
