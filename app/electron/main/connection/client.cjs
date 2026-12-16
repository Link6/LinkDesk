// @ts-check
// The Rust module serves its compiled React client and both WebAssembly
// modules. Keep the isolated session on its own port, including WebSockets:
// cookie host matching alone does not distinguish two loopback ports.
/** @param {string} url @param {string} origin */
function sessionRequestAllowed(url, origin) {
  try {
    const dest = new URL(url)
    if (dest.protocol === 'ws:') return dest.origin === origin.replace('http:', 'ws:')
    return dest.protocol === 'http:' && dest.origin === origin
  } catch { return false }
}
/** @param {Electron.Session} isolated @param {string} origin */
function restrictSession(isolated, origin) {
  isolated.webRequest.onBeforeRequest(
    {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},
    ({url}, respond) => respond({ cancel: !sessionRequestAllowed(url,origin) })
  )
}
module.exports = { restrictSession, sessionRequestAllowed }
