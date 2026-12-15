const { readFile } = require('node:fs/promises')
const path = require('node:path')
const { context } = require('esbuild')

// Serve only in-memory outputs. The real desktop entry points never import preview code.
const options = {
  absWorkingDir: path.resolve(__dirname, '..'),
  bundle: true, platform: 'browser', jsx: 'automatic', write: false,
  outdir: 'dist/preview', assetNames: 'assets/[name]', publicPath: '/',
  entryPoints: {
    index: 'index.html', 'file-dialog': 'file-dialog.html', viewer: 'preview/viewer.html',
    'dist/home': 'preview/home.jsx', 'dist/file-dialog': 'preview/file-dialog.jsx',
    'dist/viewer': 'preview/viewer.js', 'styles/home': 'styles/home.css',
    'styles/file-dialog': 'styles/file-dialog.css'
  },
  loader: { '.html': 'copy', '.svg': 'file' },
  plugins: [{
    name: 'viewer-shadow-styles',
    setup(build) {
      build.onLoad({ filter: /[\\/]viewer[\\/].*\.css$/ }, async ({ path }) =>
        ({ contents: await readFile(path, 'utf8'), loader: 'text' }))
    }
  }]
}

async function serve() {
  const ctx = await context(options)
  try {
    await ctx.rebuild()
    const { port } = await ctx.serve({ host: '127.0.0.1' })
    const url = 'http://127.0.0.1:' + port
    console.log('LinkDesk 本地模拟预览，刷新页面即可加载修改。')
    console.log('首页      ' + url + '/')
    console.log('发送文件  ' + url + '/file-dialog.html')
    console.log('远程窗口  ' + url + '/viewer.html')
    process.once('SIGINT', () => ctx.dispose())
    process.once('SIGTERM', () => ctx.dispose())
  } catch (error) {
    await ctx.dispose()
    throw error
  }
}

if (require.main === module) serve().catch(error => {
  console.error(error)
  process.exitCode = 1
})
module.exports = { options }
