import { useState } from 'react'

// Remount the form and subscriptions together when the injected host changes.
// A pending snapshot must never leave another host's controls available.
export function useHostKey(api: object) {
  const [host, setHost] = useState({ api, key: 0 })
  if (host.api === api) return host.key
  const key = host.key + 1
  setHost({ api, key })
  return key
}
