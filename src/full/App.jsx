import { useEffect, useState } from 'react'
import { createRouter } from './router.js'
import { chapters } from './chapters.js'
import HumidityBadge from '../shared/HumidityBadge.jsx'
import styles from './App.module.css'

const routes = chapters.map((c) => ({ path: c.path, chapter: c }))

export default function App() {
  const [route, setRoute] = useState(() => routes[0])
  useEffect(() => {
    const router = createRouter(routes, setRoute)
    setRoute(router.current())
  }, [])
  const ch = route.chapter
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <h1>乐器维护说明 · 完整站</h1>
        <nav>
          {chapters.map((c) => (
            <a
              key={c.path}
              href={`#/${c.path}`}
              className={c.path === ch.path ? styles.active : ''}
            >
              {c.title}
            </a>
          ))}
        </nav>
      </header>
      <main>
        <h2>
          {ch.title} <HumidityBadge rh={ch.rh} />
        </h2>
        <img className={styles.figure} src={ch.image} alt={ch.imageAlt} />
        <ol>
          {ch.sections.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
      </main>
    </div>
  )
}
