// The Rust module serves its compiled React client and both WebAssembly
// modules. Keep the isolated session on its own port, including WebSockets:
// cookie host matching alone does not distinguish two loopback ports.
function sessionRequestAllowed(url, origin) {
  try {
    const dest = new URL(url)
    if (dest.protocol === 'ws:') return dest.origin === origin.replace('http:', 'ws:')
    return dest.protocol === 'http:' && dest.origin === origin
  } catch { return false }
}
function restrictSession(isolated, origin) {
  isolated.webRequest.onBeforeRequest(
    {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},
    ({url}, respond) => respond({ cancel: !sessionRequestAllowed(url,origin) })
  )
}
module.exports = { restrictSession, sessionRequestAllowed }
