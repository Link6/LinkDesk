import { useEffect } from 'react'
import { useDesktop } from './useDesktop.js'

export function useHomeShortcuts(home, sessions, notice) {
  const { focusSession, macHost } = useDesktop()
  useEffect(() => {
    const root = home.current
    const doc = root.ownerDocument
    const win = doc.defaultView
    function keydown(event) {
      const primary = macHost ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (!primary || event.altKey || event.shiftKey || event.isComposing || event.defaultPrevented) return
      // Standalone windows also receive shortcuts while focus rests on the body.
      const target = event.target === win || event.target === doc ? doc.activeElement : event.target
      if (!root.contains(target) && !(target === doc.body && root.parentElement === doc.body)) return
      if (event.code === 'KeyS' && root.querySelector('#editor[open]')) {
        event.preventDefault()
        if (!event.repeat) root.querySelector('#save-device').click()
        return
      }
      if (root.querySelector('dialog[open]')) return
      const id = { KeyL: 'quick-host', KeyF: 'search' }[event.code]
      if (id) {
        event.preventDefault()
        const input = root.querySelector('#' + id)
        input.focus()
        input.select()
      }
      if (/^Digit[1-9]$/.test(event.code)) {
        const session = sessions[Number(event.code.slice(-1)) - 1]
        if (session) {
          event.preventDefault()
          focusSession(session.id, notice)
        }
      }
    }
    win.addEventListener('keydown', keydown)
    return () => win.removeEventListener('keydown', keydown)
  }, [home, sessions, notice, focusSession, macHost])
}
