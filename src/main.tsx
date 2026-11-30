import React from 'react'
import ReactDOM from 'react-dom/client'
import { RouterProvider } from 'react-router-dom'
import { router } from './routes/router'
import { NotesProvider } from './state/NotesContext'
import './styles.css'

// 列表滚动位置由 useListScroll 按展区自行恢复, 关掉浏览器原生恢复避免两套机制打架
if ('scrollRestoration' in history) {
  history.scrollRestoration = 'manual'
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <NotesProvider>
      <RouterProvider router={router} />
    </NotesProvider>
  </React.StrictMode>,
)
