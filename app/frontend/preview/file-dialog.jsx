import { createRoot } from 'react-dom/client'
import { FileDialog } from '../src/pages/FileDialog.jsx'

/** @type {import('../../../contracts/file-dialog.ts').FileDialogApi} */
const api = {
  details: async () => ({
    name: '模拟设备', host: 'studio.example', mode: 'ard', files: ['示例文档.pdf', '预览.png'],
    bytes: 2300000, method: 'sftp', folder: '', username: 'demo', port: 22,
    directory: 'Downloads', cached: true, canRemember: false
  }),
  choose: async () => '/Demo/Shared',
  answer: result => {
    root.render(<p role="status">{result ? '模拟完成，未发送文件。' : '已取消。'} <a href="">重新预览</a></p>)
  }
}
const root = createRoot(document.body)
document.title = '发送文件 · 本地模拟预览'
root.render(<FileDialog api={api} />)
