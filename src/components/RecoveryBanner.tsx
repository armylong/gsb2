import type { Snapshot } from '../types';
import { engine } from '../useEngine';

interface Props {
  snap: Snapshot;
}

export function RecoveryBanner({ snap }: Props) {
  const notice = snap.recoveryNotice;
  if (!notice) return null;

  return (
    <div className="banner warn">
      <strong>恢复提示：</strong>你离开期间，<strong>{notice.takenOverBy}</strong> 已接手
      「{notice.docName}」，正式提纲当前为 <strong>v{notice.currentVersion}</strong>
      （你未确认的文字停留在基于 v{notice.myDraftVersion} 的本地草稿，没有进入正式提纲）。
      <div className="banner-actions">
        {notice.practiceDocId ? (
          <button className="primary" onClick={() => engine.setCurrentDoc(notice.practiceDocId!)}>
            打开已生成的练习副本
          </button>
        ) : (
          <button className="primary" onClick={() => engine.saveAsPractice()}>
            把我的草稿另存为练习副本
          </button>
        )}
        <button onClick={() => engine.dismissRecovery()}>知道了，关闭提示</button>
      </div>
    </div>
  );
}
