// @ts-check
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { FileDialog } from './pages/FileDialog.jsx'

const api = window.fileDialog
if (!api) throw Error('无法加载文件发送窗口。')
function onReady() {
  document.documentElement.dataset.ready = '1'
}
flushSync(() => createRoot(document.body).render(<FileDialog api={api} onReady={onReady} />))
