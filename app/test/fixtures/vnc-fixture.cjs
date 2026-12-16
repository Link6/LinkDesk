const net = require('node:net')
const { once } = require('node:events')

// A deterministic desktop with light, dark and detailed areas behind the
// floating controls. Keep the native renderer out of ordinary fixture runs.
function scenicDesktop(width, height) {
  const { Resvg } = require('@resvg/resvg-js')
  const gradient = (id, ...colors) => `<linearGradient id="${id}" x2="0" y2="1">
    ${colors.map((c, i) => `<stop offset="${i / (colors.length - 1)}" stop-color="${c}"/>`).join('')}
  </linearGradient>`
  // Irregular, reproducible ridge lines. Repeat the hills below the shoreline.
  const ridge = (fill, heights, roughness) => {
    let d = 'M0 558'
    for (let x = 0; x < 1600; x += 4) {
      const at = x * (heights.length - 1) / 1600
      const index = Math.floor(at)
      const y = heights[index] + (heights[index + 1] - heights[index]) * (at - index)
      const wave = Math.sin(x / 20 + roughness) + 0.45 * Math.cos(x / 8) + 0.23 * Math.sin(x / 2.7)
      d += 'L' + x + ' ' + Math.min(558, Math.round(y + wave * roughness))
    }
    return `<path d="${d}L1600 ${heights.at(-1)}V558Z" fill="url(#${fill})"/>`
  }
  const mountains = [
    ridge('far', [320, 366, 318, 392, 383, 412, 355, 297, 365, 423, 392, 453, 389, 410, 350, 263, 318], 10),
    ridge('mid', [230, 273, 346, 320, 362, 414, 407, 451, 418, 463, 485, 483, 452, 403, 414, 379, 334], 6),
    ridge('near', [306, 383, 360, 417, 432, 465, 509, 516, 532, 550, 560, 540, 512, 493, 436, 478, 441], 5),
    ridge('shore', [447, 460, 504, 509, 535, 551, 563, 568, 563, 563, 563, 562, 552, 543, 517, 501, 479], 3)
  ].join('')
  const glints = Array.from({ length: 96 }, (_, i) => {
    const x = 1080 + (23 + i * 1.6) * Math.sin(i * 1.9)
    return `<ellipse cx="${x}" cy="${560 + i * 2.7}" rx="${4 + i % 19}" ry="1.1" opacity="${0.68 - i / 150}"/>`
  }).join('')
  const pines = [[8,763,1.9], [55,780,1.3], [98,802,2.25], [153,805,1.1], [192,810,1.4],
    [244,835,.72], [263,851,.98], [325,850,.57], [1430,827,.88], [1459,818,1.2],
    [1492,801,.78], [1534,796,1.9], [1586,777,1.3]]
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 1600 900">
    <defs>
      ${gradient('sky', '#7bbbe7', '#b7dafa', '#fed3d9', '#ffc88d')}
      ${gradient('far', '#be97b8', '#ffccc1')}
      ${gradient('mid', '#848ab9', '#eab0ba')}
      ${gradient('near', '#525e9a', '#ae91b7')}
      ${gradient('shore', '#414779', '#6f709d')}
      ${gradient('water', '#ffcfcb', '#b4bde1', '#546fa6')}
      <radialGradient id="glow"><stop stop-color="#fff6bf"/><stop offset=".36" stop-color="#ffd6bc"/>
        <stop offset="1" stop-color="#ffa7c6" stop-opacity="0"/></radialGradient>
      <g id="mountains">${mountains}</g>
      <path id="pine" d="M0 -92l9 28 -4 -1 10 20 -6 -2 12 22 -9 -3 14 22 -24 -3v12h-4v-12l-24 3 14 -22 -9 3 12 -22 -6 2 10 -20 -4 1Z"/>
    </defs>
    <rect width="1600" height="558" fill="url(#sky)"/>
    <ellipse cx="1080" cy="350" rx="800" ry="520" fill="url(#glow)"/>
    <circle cx="1080" cy="349" r="59" fill="#fffbe0"/>
    <g fill="#fff9ef" opacity=".36">
      <path d="M0 108 Q176 91 298 121 Q538 163 723 163 Q581 180 312 143 Q97 117 0 134Z"/>
      <path d="M1600 63 Q1417 68 1324 109 Q1187 154 1008 172 Q1215 159 1368 120 Q1475 88 1600 91Z"/>
      <path d="M862 271 Q1044 266 1281 235 Q1151 269 862 271Z"/>
    </g>
    <use href="#mountains"/>
    <rect y="558" width="1600" height="342" fill="url(#water)"/>
    <use href="#mountains" transform="translate(0 976.5) scale(1 -.75)" opacity=".61"/>
    <g fill="#fffad8">${glints}</g>
    <path fill="#2f416c" d="M0 641 Q205 711 377 780 Q559 824 907 900H0Z"/>
    <path fill="#243357" d="M0 706 Q170 744 290 822 Q420 870 673 900H0Z"/>
    <path fill="#35436f" d="M1600 658 Q1491 731 1365 760 Q1290 817 985 900H1600Z"/>
    <path fill="#202e53" d="M1600 753 Q1484 767 1381 834 Q1321 842 1214 900H1600Z"/>
    ${pines.map(([x,y,s]) => `<use href="#pine" fill="${x < 800 ? '#243357' : '#202e53'}" transform="translate(${x} ${y}) scale(${s})"/>`).join('')}
    <g stroke="#495377" fill="none" stroke-width="3" stroke-linecap="round">
      <path d="M477 235q10 -2 14 5q4 -9 14 -9M526 215q6 0 10 5q3 -8 9 -7M437 263q6 -1 9 3q3 -6 8 -6"/>
    </g>
    <rect width="1600" height="36" fill="#fafbff" opacity=".65"/>
    <path fill="#243451" d="M23 9h6v13h13v5H23Z M33 9h9v9h-5v-4h-4Z"/>
    <g fill="#20324d" font-family="Microsoft YaHei UI, Segoe UI, Arial" font-size="17">
      <text x="61" y="24" font-weight="bold">访达</text>
      ${['文件', '编辑', '显示', '前往', '窗口', '帮助'].map((title, i) => `<text x="${122 + i * 58}" y="24">${title}</text>`).join('')}
      <text x="1576" y="24" text-anchor="end">周日  09:41</text>
    </g>
    <g fill="none" stroke="#243451" stroke-width="2.2" stroke-linecap="round">
      <rect x="1334" y="11" width="26" height="14" rx="4"/><path d="M1364 16v4"/>
      <path d="M1385 14q11 -10 22 0M1389 18q7 -6 14 0M1393 22q3 -2 6 0"/>
      <circle cx="1437" cy="16" r="7"/><path d="M1442 21l6 6"/>
    </g>
    <rect x="1337" y="14" width="18" height="8" rx="2" fill="#243451"/>
  </svg>`
  const rgba = new Resvg(svg).render().pixels
  for (let i = 0; i < rgba.length; i += 4) {
    const red = rgba[i]
    rgba[i] = rgba[i + 2]
    rgba[i + 2] = red
    rgba[i + 3] = 0
  }
  return rgba
}

// Loopback-only RFB 3.8 fixture. No real desktop or account is involved.
async function startFixture({ scenic = false } = {}) {
  const width = 1600, height = 900
  const init = Buffer.alloc(28)
  init.writeUInt16BE(width, 0)
  init.writeUInt16BE(height, 2)
  init.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0], 4) // BGRX
  init.writeUInt32BE(4, 20)
  init.write('test', 24)

  const frame = Buffer.alloc(16 + width * height * 4)
  frame.writeUInt16BE(1, 2) // One raw rectangle, origin (0, 0)
  frame.writeUInt16BE(width, 8)
  frame.writeUInt16BE(height, 10)
  if (scenic) scenicDesktop(width, height).copy(frame, 16)
  else frame.fill(Buffer.from([85, 63, 42, 0]), 16)

  const keys = []
  const pointers = []
  const texts = []
  let reply = false
  const sockets = new Set()
  let accepts = 0
  const server = net.createServer(socket => {
    accepts++
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.write('RFB 003.008\n')
    let phase = 0
    let pending = Buffer.alloc(0)
    let skip = 0
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk])
      while (pending.length) {
        // Skip uninterpreted payloads across TCP chunks, including clipboard text.
        if (skip) {
          const n = Math.min(skip, pending.length)
          pending = pending.subarray(n)
          skip -= n
          continue
        }
        if (phase < 3) {
          const length = phase === 0 ? 12 : 1
          if (pending.length < length) return
          if (phase === 0) socket.write(Buffer.from([1, 1])) // Security type None
          if (phase === 1) {
            if (pending[0] !== 1) return socket.destroy()
            socket.write(Buffer.alloc(4)) // SecurityResult OK
          }
          if (phase === 2) socket.write(init)
          phase++
          pending = pending.subarray(length)
          continue
        }

        const type = pending[0]
        let length = [20, 0, 4, 10, 8, 6, 8][type]
        if (!length) return socket.destroy()
        if (pending.length < length) return
        switch (type) {
          case 0: break // SetPixelFormat (zDesk requests BGRX)
          case 2: skip = pending.readUInt16BE(2) * 4; break // SetEncodings
          case 3: // No changes to report for incremental updates.
            if (!pending[1]) socket.write(frame)
            break
          case 4:
            keys.push({ down: !!pending[1], keysym: pending.readUInt32BE(4) })
            break
          case 5:
            pointers.push({ buttons:pending[1], x: pending.readUInt16BE(2), y: pending.readUInt16BE(4) })
            break
          case 6: {
            const size = pending.readUInt32BE(4)
            if (size > 1048576) return socket.destroy()
            length += size
            if (pending.length < length) return
            texts.push(pending.toString('latin1', 8, length))
            if (reply) {
              const echo = Buffer.from(pending.subarray(0,length))
              echo[0] = 3 // ServerCutText
              socket.write(echo)
            }
            break
          }
        }
        pending = pending.subarray(length)
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  function disconnect() {
    for (const socket of sockets) socket.destroy()
  }
  return {
    port: server.address().port, keys, pointers, texts, get accepts() { return accepts },
    get active() { return sockets.size },
    disconnect,
    echo(enabled) { reply = enabled },
    close() {
      disconnect()
      return new Promise(resolve => server.close(resolve))
    }
  }
}

module.exports = { startFixture, scenicDesktop }
