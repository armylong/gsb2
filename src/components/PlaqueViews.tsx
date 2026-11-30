import { Link } from 'react-router-dom'
import type { Plaque } from '../types'
import { plaquePath } from '../routes/paths'
import { useNotes } from '../state/NotesContext'

const shapeLabel: Record<Plaque['shape'], string> = {
  horizontal: '横匾',
  vertical: '竖匾',
  fan: '扇形匾',
  gourd: '葫芦匾',
}

export function PlaqueCard({ plaque }: { plaque: Plaque }) {
  const { hasNote } = useNotes()
  return (
    <Link to={plaquePath(plaque.id)} className="card">
      {hasNote(plaque.id) && <span className="note-dot" title="你留过私人记号" />}
      <p className="plaque-title">{plaque.title}</p>
      <div className="meta">
        <div>{plaque.dynasty}</div>
        <div>{plaque.calligrapher} 书</div>
        <div>
          {shapeLabel[plaque.shape]} · {plaque.location}
        </div>
        {plaque.slow && <span className="slow-tag">慢加载样例</span>}
      </div>
    </Link>
  )
}

export function PlaqueListItem({ plaque }: { plaque: Plaque }) {
  const { hasNote } = useNotes()
  return (
    <Link to={plaquePath(plaque.id)} className="card">
      {hasNote(plaque.id) && <span className="note-dot" title="你留过私人记号" />}
      <p className="plaque-title">{plaque.title}</p>
      <div className="meta">
        {plaque.dynasty} · {plaque.calligrapher} · {shapeLabel[plaque.shape]}
        {plaque.slow && (
          <>
            {' '}
            <span className="slow-tag">慢加载样例</span>
          </>
        )}
      </div>
      <div className="meta" style={{ marginTop: 6 }}>
        {plaque.description}
      </div>
    </Link>
  )
}

export function PlaqueTableRow({ plaque }: { plaque: Plaque }) {
  const { hasNote } = useNotes()
  return (
    <tr>
      <td>
        <Link to={plaquePath(plaque.id)}>{plaque.title}</Link>
        {hasNote(plaque.id) && <span className="note-dot" style={{ position: 'static', marginLeft: 8 }} />}
      </td>
      <td>{plaque.dynasty}</td>
      <td>{plaque.calligrapher}</td>
      <td>{shapeLabel[plaque.shape]}</td>
      <td>{plaque.slow ? <span className="slow-tag">慢</span> : '—'}</td>
    </tr>
  )
}
