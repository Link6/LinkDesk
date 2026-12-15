// Defer V, not the modifier. While the main process checks the local file
// list, keep key-up events in order so a fast text paste still reaches the
// guest as one chord. Only a real key press on the focused surface starts it.
function filePasteRouter({ mac, active, inspect, transfer, replay, consume, notice, isPaste }) {
  let pending, pasting = false
  function cancel() { pending = null; pasting = false }
  function suppress(event) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  function handle(event) {
    if ((!event.isTrusted && !event.captured) || !active(event.target)) return false
    if (pending) {
      suppress(event)
      pending.push(event)
      return true
    }
    if (event.code !== 'KeyV') return false
    if (pasting && (event.type === 'keyup' || event.repeat)) {
      suppress(event)
      if (event.type === 'keyup') pasting = false
      return true
    }
    pasting = false
    if (!event.isTrusted || event.type !== 'keydown' || event.repeat || event.isComposing || event.shiftKey) return false
    if (isPaste ? !isPaste(event) : event.altKey ||
        (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return false
    suppress(event)
    const batch = pending = [event]
    inspect().catch(() => ({error:'剪贴板不可用，请使用「发送文件」'})).then(result => {
      if (pending !== batch) return
      pending = null
      if (!active(event.target)) return
      pasting = !!(result?.token || result?.error)
      if (pasting) consume()
      for (const held of batch) {
        if (pasting && held.code === 'KeyV') {
          if (held.type === 'keyup') pasting = false
        } else replay(held)
      }
      if (result?.token) transfer(result.token)
      else if (result?.error) notice(result.error)
    })
    return true
  }
  return { handle, cancel }
}
if (typeof module !== 'undefined') module.exports = { filePasteRouter }
