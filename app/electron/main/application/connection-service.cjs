// @ts-check
const { app, dialog } = require('electron')
const { route } = require('../connection/network.cjs')
const { startGateway, target } = require('../connection/gateway.cjs')
const { loadModule } = require('../connection/runtime.cjs')
const { scope } = require('../storage/vault.cjs')
const { transferSettings } = require('../storage/profiles.cjs')
const { transferSession } = require('../files/transfer.cjs')

function createConnectionService({ home, store, vault, targetRuntime }) {
  async function prepare(input, record, signal) {
    const useSaved = input.useSavedPassword === true
    // Matching another entry by address for history must not authorize a read.
    if (useSaved && (!input.id || input.id !== record.id)) throw Error('请从已保存的设备记录中使用密码。')
    const save = input.savePassword === true
    if (useSaved && (save || input.password)) throw Error('请只选择一种密码来源。')
    const ticket = useSaved || save ? vault.begin(record) : null
    const { device, backup, ms } = await route(input, record, { signal })
    signal.throwIfAborted()
    const initial = Number.isFinite(ms) ? { ms, at:Date.now() } : undefined
    if (backup && (save || useSaved)) {
      throw Error('备用地址不能使用或保存主地址的密码，请核对地址后手动输入并取消保存。')
    }
    if (backup && input.password && !input.useBackup) {
      const answer = await dialog.showMessageBox(home, {
        type:'question', signal, message:'主地址不可达，确认使用备用地址？',
        detail:'仅在确定这是同一台设备时继续。将使用本次输入的密码连接 ' + device.host + '（端口 ' + device.port + '）。',
        buttons:['取消','使用备用地址'], defaultId:0, cancelId:0, noLink:true
      })
      signal.throwIfAborted()
      if (answer.response !== 1) throw Error('已取消使用备用地址。')
    }
    const native = await loadModule(targetRuntime, app.isPackaged ? process.resourcesPath : null)
    signal.throwIfAborted()
    let password = input.password
    input.password = ''
    let rotate = false
    if (useSaved) {
      const saved = store.value.recent.find(item => item.id === record.id)
      if (!saved || scope(saved) !== scope(record) || scope({...device, id:record.id}) !== scope(saved)) {
        throw Error('地址或账户已变更，请重新输入密码。')
      }
      const result = await vault.read(saved, ticket)
      password = result.password
      rotate = result.rotate
    }
    const auth = target({ ...device, password })
    try {
      const pendingSave = save || rotate ? await vault.seal(record, password, ticket) : null
      password = ''
      signal.throwIfAborted()
      const engine = await startGateway(native, auth)
      return { device, backup, initial, engine, pendingSave }
    } finally {
      auth.password = ''
    }
  }

  function openFiles(record, device, backup) {
    const { id } = record
    const prior = store.value.recent.find(item => item.id === id)
    const destination = !backup && prior && scope(prior) === scope(record) ? prior.transfer : undefined
    return transferSession(device, destination, async next => {
      if (backup) return
      const transfer = transferSettings(next)
      if (!transfer) throw Error('无效的传输设置。')
      await store.change(state => ({
        recent: state.recent.map(item => item.id === id && scope(item) === scope(record)
          ? { ...item, transfer } : item)
      }))
    })
  }

  return { prepare, openFiles }
}

module.exports = { createConnectionService }
