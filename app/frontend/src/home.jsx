import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Home } from './pages/Home.jsx'
import { desktopApi } from './services/desktop.js'

document.documentElement.dataset.platform = desktopApi.platform || 'win32'
flushSync(() => createRoot(document.body).render(<Home />))
