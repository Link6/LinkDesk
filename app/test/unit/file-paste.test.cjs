const {test} = require('node:test')
const assert = require('node:assert/strict')
const { filePasteRouter } = require('../../electron/preload/file-paste.js')
const { createShortcutMapper } = require('../../shared/input/shortcuts.js')

function scenario(mac = false) {
  const trace = [], wait = Promise.withResolvers()
  const key = (overrides = {}) => ({
    isTrusted:true, target:'surface', type:'keydown', code:'KeyV', ctrlKey:!mac, metaKey:mac,
    preventDefault() { this.stopped = true }, stopImmediatePropagation() {}, ...overrides
  })
  const router = filePasteRouter({
    mac, active:target => target === 'surface',
    inspect:() => { trace.push('inspect'); return wait.promise },
    transfer:token => trace.push(token), consume:() => trace.push('consume'),
    replay:ev => trace.push(ev.type + ev.code), notice:err => trace.push(err)
  })
  const settle = async result => { wait.resolve(result); await new Promise(resolve => setImmediate(resolve)) }
  return { router, trace, key, settle }
}

for (const mac of [true,false]) {
  const shortcut = mac ? 'Command+V' : 'Ctrl+V'
  test(shortcut + ' on remote canvas snapshots a file list exactly once, suppressing repeat and keyup', async () => {
    const { router, trace, key, settle } = scenario(mac)
    const first = key()
    assert.ok(router.handle(first))
    assert.ok(first.stopped)
    router.handle(key({repeat:true}))
    await settle({token:'files'})
    assert.ok(router.handle(key({repeat:true})))
    assert.ok(router.handle(key({type:'keyup',ctrlKey:false,metaKey:false})))
    assert.deepEqual(trace,['inspect','consume','files'])
  })
  test(shortcut + ' preserves ordinary paste order when the user releases both keys immediately', async () => {
    const { router, trace, key, settle } = scenario(mac)
    const mod = mac ? 'MetaLeft' : 'ControlLeft'
    router.handle(key())
    router.handle(key({type:'keyup'}))
    router.handle(key({type:'keyup',code:mod,metaKey:false,ctrlKey:false}))
    await settle({})
    assert.deepEqual(trace,['inspect','keydownKeyV','keyupKeyV','keyup' + mod])
  })
  test(shortcut + ' ignores local editors, composition, synthetic events and other bindings', () => {
    const { router, trace, key } = scenario(mac)
    for (const change of [{target:'draft'},{shiftKey:true},{isComposing:true},{altKey:true},
      {ctrlKey:mac,metaKey:!mac},{isTrusted:false},{code:'KeyC'}]) {
      assert.equal(router.handle(key(change)),false)
    }
    assert.deepEqual(trace,[])
  })
}
test('focus loss discards the pending clipboard result', async () => {
  const { router, trace, key, settle } = scenario()
  router.handle(key())
  router.cancel()
  await settle({token:'old'})
  assert.deepEqual(trace,['inspect'])
})
test('pending Ctrl in each mapper mode does not leak a chord when sending files', () => {
  for (const mode of ['office','developer','custom']) {
    const log = []
    const mapper = createShortcutMapper(code=>log.push(code),codes=>log.push(codes))
    mapper.configure(mode)
    mapper.handle({type:'keydown',code:'ControlLeft',ctrlKey:true})
    mapper.consumePaste()
    mapper.handle({type:'keyup',code:'ControlLeft',ctrlKey:false})
    assert.deepEqual(log,[])
  }
})
