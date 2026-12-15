import { useEffect } from 'react'
import { dialog, el } from '../components/dialog.js'
import { useDesktop } from './useDesktop.js'

export function useHomeShortcuts(sessions, notice) {
  const { focusSession, macHost } = useDesktop()
  useEffect(() => {
    function keydown(event) {
      const primary = macHost ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (!primary || event.altKey || event.shiftKey || event.isComposing || event.defaultPrevented) return
      if (event.code === 'KeyS' && dialog('editor').open) {
        event.preventDefault()
        if (!event.repeat && !event.isComposing) el('save-device').click()
        return
      }
      if (document.querySelector('dialog[open]')) return
      const id = { KeyL: 'quick-host', KeyF: 'search' }[event.code]
      if (id) {
        event.preventDefault()
        const input = el(id)
        if (input instanceof HTMLInputElement) {
          input.focus()
          input.select()
        }
      }
      if (/^Digit[1-9]$/.test(event.code)) {
        const session = sessions[Number(event.code.slice(-1)) - 1]
        if (session) {
          event.preventDefault()
          focusSession(session.id, notice)
        }
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [sessions, notice, focusSession, macHost])
}
