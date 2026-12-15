import { createRoot } from 'react-dom/client'
import { Home } from '../src/pages/Home.jsx'
import { mockDesktop } from './desktop.ts'

const api = mockDesktop()
document.documentElement.dataset.platform = api.platform
document.title = 'LinkDesk · 本地模拟预览'
createRoot(document.body).render(<Home api={api} />)
