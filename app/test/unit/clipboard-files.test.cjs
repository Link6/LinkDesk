const test = require('node:test')
const assert = require('node:assert/strict')
const { readClipboardFiles } = require('../../electron/main/files/clipboard-files.cjs')

// Synthetic Electron 45 ClipboardItems. Never read or replace the OS clipboard.
const raw = name => 'electron application/osclipboard;format="' + name + '"'
function clipboard(...entries) {
  return {
    async read() {
      return entries.map(entry => ({
        types: Object.keys(entry),
        async getType(type) {
          const body = entry[type]
          if (body === undefined) assert.fail('unrelated clipboard payload requested')
          return new Blob([body])
        }
      }))
    }
  }
}

test('Explorer multi-selection uses the system file list, preserves order and decodes once', async () => {
  const data = clipboard({
    [raw('FileNameW')]: undefined, 'text/plain': undefined,
    'text/uri-list':'# files\r\nfile:///C:/%E9%A1%B9%E7%9B%AE/1%20a%23.txt\r\nfile:///D:/Docs/%2520.pdf\r\n'
  })
  assert.deepEqual(await readClipboardFiles(data, 'win32'), ['C:\\项目\\1 a#.txt', 'D:\\Docs\\%20.pdf'])
})

test('Finder lists and separate file URL items preserve Unicode and avoid duplicates', async () => {
  const data = clipboard(
    { 'text/uri-list':'file:///Users/test/文件%201\nfile://localhost/Users/test/%25name%3F' },
    { [raw('public.file-url')]:'file:///Users/test/文件%201' },
    { [raw('public.file-url')]:'file:///Users/test/final.pdf' })
  assert.deepEqual(await readClipboardFiles(data, 'darwin'), ['/Users/test/文件 1','/Users/test/%name?','/Users/test/final.pdf'])
})

test('ordinary text paths, links, bookmarks and custom types are never treated as local files', async () => {
  const data = clipboard({
    'text/plain':undefined, 'web text/uri-list':undefined, 'electron application/bookmark':undefined,
    'text/html':undefined, 'image/png':undefined, [raw('public.url')]:undefined
  })
  for (const platform of ['win32','darwin']) {
    assert.deepEqual(await readClipboardFiles(data, platform), [])
    assert.deepEqual(await readClipboardFiles(clipboard({'text/uri-list':'https://example.org/'}), platform), [])
  }
})

test('raw Windows DROPFILES preserves every entry, including Chinese names', async () => {
  const names = ['C:\\中文\\a.txt','C:\\a b\\🍎.png']
  const header = Buffer.alloc(24)
  header.writeUInt32LE(header.length,0)
  header.writeUInt32LE(1,16)
  const drop = Buffer.concat([header,Buffer.from(names.join('\0') + '\0\0','utf16le')])
  const data = clipboard({ [raw('CF_HDROP')]:drop,[raw('FileNameW')]:undefined })
  assert.deepEqual(await readClipboardFiles(data,'win32'), names)
  const single = clipboard({ [raw('FileNameW')]:Buffer.from(names[0] + '\0','utf16le') })
  assert.deepEqual(await readClipboardFiles(single,'win32'), [names[0]])
})

test('legacy Finder XML filename arrays decode escaped characters', async () => {
  const data = clipboard({[raw('NSFilenamesPboardType')]:
    '<?xml version="1.0"?><plist><array><string>/Users/test/a&amp;b</string>\n<string>/tmp/猫</string></array></plist>'})
  assert.deepEqual(await readClipboardFiles(data,'darwin'), ['/Users/test/a&b', '/tmp/猫'])
})

test('reject malformed selections without exposing a filename or sending a partial list', async () => {
  for (const uri of [
    'file://server/secret/share', 'file:///C:/secret%00.txt', 'file:///C:/secret%2Fhey',
    'file:///C:/secret:stream', 'file:///C:/secret/../b', 'file:///C:/secret%5Ctemp',
    'file:///C:/secret/NUL', 'file:relative-secret', 'file:///C:/secret%ZZ',
    'file:///C:/secret?name', 'file:///C:/secret#fragment'
  ]) {
    const data = clipboard({'text/uri-list':'file:///C:/ok.txt\r\n' + uri})
    await assert.rejects(readClipboardFiles(data,'win32'), error => !error.message.includes('secret'))
  }
  for (const malformed of [Buffer.alloc(4),Buffer.alloc(20),Buffer.alloc(80)]) {
    const data = clipboard({[raw('CF_HDROP')]:malformed})
    await assert.rejects(readClipboardFiles(data,'win32'), /重新复制/)
  }
  const denied = { async read() { throw Error('error at /home/secret') } }
  await assert.rejects(readClipboardFiles(denied,'darwin'), error => !error.message.includes('secret'))
  const bookmark = { types:['text/uri-list'], getType:async () => ({ title:'secret', url:'file:///tmp/secret' }) }
  await assert.rejects(readClipboardFiles({read:async () => [bookmark]}, 'darwin'), /重新复制/)
})
