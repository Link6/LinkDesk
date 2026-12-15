import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Home } from './pages/Home.jsx'

const api = window.desktop
if (!api) throw Error('无法加载首页。')
document.documentElement.dataset.platform = api.platform || 'win32'
flushSync(() => createRoot(document.body).render(<Home api={api} />))
