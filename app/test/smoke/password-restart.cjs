// Node parent, two short-lived Electron processes with the same disposable
// app profile. Only a digest of a random synthetic sample crosses the restart.
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomBytes } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const cache = path.resolve(__dirname,'../../.cache')
const digest = s => createHash('sha256').update(s).digest('hex')
if (!process.versions.electron) {
  fs.mkdirSync(cache,{recursive:true})
  const profile = fs.mkdtempSync(path.join(cache,'restart-'))
  try {
    for (const phase of ['write','read']) {
      execFileSync(require('electron'),[__filename,phase,path.basename(profile)],{windowsHide:true,timeout:25000})
    }
    console.log('PASS Windows safeStorage across full process restart, tamper refusal, deletion')
  } finally { fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200}) }
} else {
  const { app, safeStorage } = require('electron')
  const { openVault } = require('../../electron/main/storage/vault.cjs')
  const [phase,name] = process.argv.slice(2)
  if (!/^restart-[a-zA-Z0-9]{6}$/.test(name)) throw Error('Expected disposable profile')
  const root = path.join(cache,name)
  app.setPath('userData',root)
  const proof = path.join(root,'proof')
  const directory = path.join(root,'vault')
  const device = { id:'test', mode:'ard', host:'test.invalid', username:'example',port:5900 }
  app.whenReady().then(async () => {
    const vault = await openVault(directory, safeStorage)
    const ticket = vault.begin(device)
    if (phase === 'write') {
      const secret = randomBytes(32).toString('hex') + ' 中文'
      fs.writeFileSync(proof,digest(secret))
      if (!await vault.commit(await vault.seal(device,secret,ticket),device)) throw Error()
    } else {
      const {password} = await vault.read(device,ticket)
      if (digest(password) !== fs.readFileSync(proof,'ascii')) throw Error()
      const file = path.join(directory,ticket.name)
      const data = fs.readFileSync(file)
      data[data.length-1] ^= 1
      fs.writeFileSync(file,data)
      if (await vault.read(device,ticket).then(()=>true,()=>false)) throw Error()
      await vault.clear()
      if (fs.readdirSync(directory).length) throw Error()
    }
  }).then(()=>app.exit(0),()=>app.exit(1))
}
