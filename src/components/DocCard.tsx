import { EQUIPMENT_NAMES } from '../data/fixtures';
import { useEquipmentDoc } from '../hooks/useEquipmentDoc';
import { fmtTime } from '../util';

// 小卡片：和正文页同时订阅同一份说明。
// 它和正文页挂载时会各自发起一次检查，但在途请求被去重，只发一次网络请求
// （看检查台里"发起/实发"两列的差值）。收起卡片不会取消正文页等待的回执。
export function DocCard({ id }: { id: string }) {
  const { entry, online } = useEquipmentDoc(id);
  const name = EQUIPMENT_NAMES[id] ?? id;

  return (
    <section className="panel doccard">
      <h3>小卡片 · {name}</h3>
      {entry ? (
        <>
          <p className="doccard-body">{entry.shown.body.slice(0, 42)}…</p>
          <p className="doccard-meta">
            v{entry.shown.version} · 检查于 {fmtTime(entry.checkedAt)}
            {entry.latest.version > entry.shown.version && ` · 新稿 v${entry.latest.version} 已到`}
            {!online && ' · 离线留存'}
          </p>
        </>
      ) : (
        <p className="doccard-meta">{online ? '载入中…' : '离线且无留存'}</p>
      )}
    </section>
  );
}
