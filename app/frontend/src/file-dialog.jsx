import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { FileDialog } from './pages/FileDialog.jsx'

flushSync(() => createRoot(document.body).render(<FileDialog api={window.fileDialog} />))
