const assert = require('node:assert/strict')
const { once } = require('node:events')
const net = require('node:net')

// A loopback-only link between a single test viewer and its native gateway.
// Dropping TCP here interrupts existing WebSockets without stopping the VNC
// engine. Pass bytes through unchanged and keep no application data.
async function startGatewayLink(origin) {
  const { hostname, port } = new URL(origin)
  assert.equal(hostname, '127.0.0.1')
  assert.ok(Number(port) > 0)
  const links = new Set()
  const listener = net.createServer(viewer => {
    const gateway = net.connect(Number(port), hostname)
    function closePair() {
      links.delete(closePair)
      viewer.destroy()
      gateway.destroy()
    }
    links.add(closePair)
    for (const socket of [viewer, gateway]) socket.on('error', closePair).once('close', closePair)
    viewer.pipe(gateway).pipe(viewer)
  })
  listener.listen(0, hostname)
  await once(listener, 'listening')
  function disconnect() {
    for (const closePair of links) closePair()
  }
  return {
    origin: 'http://127.0.0.1:' + listener.address().port,
    get active() { return links.size },
    disconnect,
    close() {
      disconnect()
      return new Promise(resolve => listener.close(resolve))
    }
  }
}

module.exports = { startGatewayLink }
