const root = require('../electron/root.cjs')
// Release build only. Do not include this module or the private key in an app.
const fs = require('node:fs')
const path = require('node:path')
const { createHash, sign } = require('node:crypto')
const { manifestName, setupName, signedBytes, verifyManifest } = require('../electron/main/updates/updates.cjs')

function signUpdate(setupPath, version, keys) {
  const file = path.basename(setupPath)
  if (file !== setupName(version)) throw Error('Expected installer name ' + setupName(version))
  const stat = fs.lstatSync(setupPath)
  if (!stat.isFile()) throw Error('Expected a regular installer file')
  const fd = fs.openSync(setupPath, 'r')
  const hash = createHash('sha256')
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let count
    while ((count = fs.readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, count))
  } finally { fs.closeSync(fd) }
  const manifest = { version, file, size: stat.size, sha256: hash.digest('hex') }
  const privateKey = keys?.privateKey ?? fs.readFileSync(path.join(root, '.cache', 'update-private.pem'))
  const publicKey = keys?.publicKey ?? fs.readFileSync(path.join(root, 'electron/main/updates/update-key.pem'))
  manifest.signature = sign(null, signedBytes(manifest), privateKey).toString('base64')
  const contents = JSON.stringify(manifest, null, 2) + '\n'
  verifyManifest(contents, publicKey)
  const out = path.join(path.dirname(setupPath), manifestName)
  fs.writeFileSync(out + '.tmp', contents)
  fs.renameSync(out + '.tmp', out)
  return out
}

module.exports = { signUpdate }

if (require.main === module) console.log(signUpdate(process.argv[2], require('../package.json').version))
