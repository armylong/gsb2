import { createBrowserRouter, Navigate } from 'react-router-dom'
import AppLayout from '../components/AppLayout'
import ComparePage from '../pages/ComparePage'
import HomePage from '../pages/HomePage'
import PlaquePage from '../pages/PlaquePage'
import ZonePage from '../pages/ZonePage'

// 三种页面: 展区 / 单件 / 对照; 老链接复用单件路由, 在页面内说明状态而非服务器式重定向
export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppLayout />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'zones/:zoneId', element: <ZonePage /> },
      { path: 'plaques/:id', element: <PlaquePage /> },
      { path: 'compare/:aId/:bId', element: <ComparePage /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
])
