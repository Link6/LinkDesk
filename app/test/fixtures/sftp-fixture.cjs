const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createHash, generateKeyPairSync, randomBytes } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { Server, utils } = require('ssh2')
const { OPEN_MODE, STATUS_CODE: codes } = utils.sftp

// An ephemeral loopback SFTP peer. Only synthetic bytes and a fresh throwaway
// key are used, and the server's entire remote filesystem lives in this Map.
async function fixture(t, failWrite = false) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'linkdesk-sftp-'))
  t.after(() => fs.rm(folder, {recursive:true, force:true}))
  const file = path.join(folder, '试传.bin')
  const bytes = randomBytes(530017)
  await fs.writeFile(file, bytes)
  const auth = [], remote = new Map(), removals = []
  // ssh2's Ed25519 generator strips leading zeroes from fixed-width keys.
  // Use Node's native P-256 encoding for this throwaway loopback server.
  const { privateKey } = generateKeyPairSync('ec', {
    namedCurve:'prime256v1', privateKeyEncoding:{ type:'sec1', format:'pem' }
  })
  const hostKey = utils.parseKey(privateKey)
  if (hostKey instanceof Error) throw hostKey
  const hash = createHash('sha256').update(hostKey.getPublicSSH()).digest('base64')
  const fingerprint = 'SHA256:' + hash.slice(0, -1)
  const server = new Server({ hostKeys:[privateKey] }, client => {
    client.on('error', error => {
      // Rejected host keys close during negotiation.
      if (error instanceof assert.AssertionError) throw error
    })
    client.on('authentication', ctx => {
      auth.push(ctx.method)
      if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'test-value') ctx.accept()
      else ctx.reject()
    })
    client.on('ready', () => client.on('session', accept => {
      accept().on('sftp', allow => {
        const sftp = allow()
        sftp.on('OPEN', (id, name, flags, attrs) => {
          assert.ok(flags & OPEN_MODE.EXCL)
          assert.ok(flags & OPEN_MODE.CREAT)
          assert.equal(attrs.mode & 0o777, 0o600)
          if (remote.has(name)) return sftp.status(id, codes.FAILURE)
          remote.set(name, Buffer.alloc(0))
          sftp.handle(id, Buffer.from(name))
        })
        sftp.on('LSTAT', (id, name) => {
          if (remote.has(name)) sftp.attrs(id, {size:remote.get(name).length})
          else sftp.status(id, codes.NO_SUCH_FILE)
        })
        sftp.on('WRITE', (id, handle, offset, data) => {
          if (failWrite) return sftp.status(id, codes.FAILURE, 'untrusted-server-detail')
          const name = handle.toString()
          const previous = remote.get(name)
          // The sender may have several writes outstanding. Honour their
          // offsets even if packets are split and acknowledged out of order.
          const next = Buffer.alloc(Math.max(previous.length, offset + data.length))
          previous.copy(next)
          data.copy(next, offset)
          remote.set(name, next)
          sftp.status(id, codes.OK)
        })
        sftp.on('CLOSE', id => sftp.status(id, codes.OK))
        sftp.on('REMOVE', (id, name) => {
          removals.push(name)
          remote.delete(name)
          sftp.status(id, codes.OK)
        })
      })
    }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const input = {
    host:'127.0.0.1', port:server.address().port, username:'tester', password:'test-value',
    files:[file], confirmHost:async value => value === fingerprint
  }
  return { input, fingerprint, auth, remote, removals, bytes, file, folder }
}

module.exports = { fixture }
