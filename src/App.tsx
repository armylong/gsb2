import { useEffect, useMemo, useState } from 'react';
import type { SegmentKey, Variant, ProofData } from './types';
import { SEGMENT_KEYS, SEGMENT_LABEL } from './types';
import { useProofStore } from './useProofStore';
import { LAYOUTS, fitProof } from './layout';
import { describeVersion } from './storage';
import { SegmentEditor } from './components/SegmentEditor';
import { MedalSvg } from './components/MedalSvg';
import { VersionCompare } from './components/VersionCompare';
import { RestoreDialog } from './components/RestoreDialog';
import { ResumeDialog } from './components/ResumeDialog';
import { PrintPage } from './components/PrintPage';
import type { NamedVersion } from './types';

type Mode = 'edit' | 'compare' | 'print';

const PREVIEW_SIZE = 300;

export default function App() {
  const store = useProofStore();
  const { state, dispatch, dirty, remoteNotice } = store;

  const [variant, setVariant] = useState<Variant>('standard');
  const [mode, setMode] = useState<Mode>('edit');
  const [versionName, setVersionName] = useState('');
  const [compareLeftId, setCompareLeftId] = useState<string>('');
  const [compareRightId, setCompareRightId] = useState<string>('');
  const [highlight, setHighlight] = useState<SegmentKey | null>(null);
  const [restoreSource, setRestoreSource] = useState<NamedVersion | null>(null);
  const [printVersion, setPrintVersion] = useState<NamedVersion | null>(null);
  const [showResume, setShowResume] = useState(false);

  // 重开恢复：上次关闭时留有未保存编辑
  useEffect(() => {
    if (state.closedWithUnsaved) setShowResume(true);
    // 只在挂载时判断一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lastVersion = useMemo(
    () => (state.versions.length ? [...state.versions].sort((a, b) => b.updatedAt - a.updatedAt)[0] : null),
    [state.versions],
  );

  // 比较下拉的默认值
  useEffect(() => {
    if (mode === 'compare' && state.versions.length >= 2) {
      const sorted = [...state.versions].sort((a, b) => b.updatedAt - a.updatedAt);
      if (!compareLeftId) setCompareLeftId(sorted[1].id);
      if (!compareRightId) setCompareRightId(sorted[0].id);
    }
  }, [mode, state.versions, compareLeftId, compareRightId]);

  const findVersion = (id: string) => state.versions.find((v) => v.id === id);
  const leftVersion = findVersion(compareLeftId);
  const rightVersion = findVersion(compareRightId);

  const fits = useMemo(() => fitProof(state.draft, variant), [state.draft, variant]);
  const anyOverflow = SEGMENT_KEYS.some((k) => !fits[k].fits);

  const saveNamedVersion = () => {
    const name = versionName.trim();
    if (!name) {
      alert('请先给校样起一个明确的名字，例如「送审一稿」');
      return;
    }
    dispatch({ type: 'saveVersion', name });
    setVersionName('');
  };

  const handleRestoreConfirm = (nextDraft: ProofData, restoredKeys: SegmentKey[], missingKeys: SegmentKey[]) => {
    store.replaceDraft(nextDraft);
    setRestoreSource(null);
    const missingNote =
      missingKeys.length > 0 ? `，其中 ${missingKeys.map((k) => SEGMENT_LABEL[k]).join('、')} 为空段覆盖` : '';
    setFlash(`已从旧版捡回 ${restoredKeys.map((k) => SEGMENT_LABEL[k]).join('、')}${missingNote}`);
  };

  const [flash, setFlash] = useState('');
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(''), 4000);
    return () => clearTimeout(t);
  }, [flash]);

  if (printVersion) {
    return <PrintPage version={printVersion} onClose={() => setPrintVersion(null)} />;
  }

  return (
    <div className="app">
      <header className="app-head">
        <h1>活动纪念章 · 刻字校样台</h1>
        <div className="head-status">
          <span className={`dot ${dirty ? 'dot-dirty' : 'dot-clean'}`} />
          {dirty ? '有未保存编辑（草稿已自动记住）' : '草稿与最近保存的校样一致'}
        </div>
        <nav className="mode-tabs">
          <button className={mode === 'edit' ? 'tab-on' : ''} onClick={() => setMode('edit')}>
            编辑
          </button>
          <button
            className={mode === 'compare' ? 'tab-on' : ''}
            onClick={() => setMode('compare')}
            disabled={state.versions.length < 2}
            title={state.versions.length < 2 ? '至少保留两份命名校样才能比较' : undefined}
          >
            版本比较
          </button>
        </nav>
      </header>

      {/* 多标签提示：另一边刚换过命名稿，本标签的字先保住 */}
      {remoteNotice && (
        <div className="banner" role="status">
          <div>
            <strong>另一个浏览器标签刚更新了命名校样：</strong>
            {remoteNotice.changedVersions.map((v) => describeVersion(v)).join('；')}
            。你在本标签刚输入的草稿文字已保留，未被覆盖。
          </div>
          <div className="btn-row">
            <button type="button" className="btn btn-primary btn-sm" onClick={store.adoptRemoteVersions}>
              加载另一边的校样列表
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={store.dismissRemoteNotice}>
              先不管，继续改我的草稿
            </button>
          </div>
        </div>
      )}

      {flash && <div className="flash">{flash}</div>}

      {mode === 'edit' && (
        <main className="edit-layout">
          <div className="editor-pane">
            <div className="variant-switch" role="group" aria-label="章面版式">
              {(['standard', 'narrow'] as Variant[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`chip ${variant === v ? 'chip-on' : ''}`}
                  onClick={() => setVariant(v)}
                >
                  {LAYOUTS[v].label}
                </button>
              ))}
              <span className={`muted ${anyOverflow ? 'warn-text' : ''}`}>
                {anyOverflow ? '红色标记处为当前版式放不下的位置' : '当前版式三段均可刻下'}
              </span>
            </div>

            {SEGMENT_KEYS.map((key) => (
              <SegmentEditor
                key={key}
                segmentKey={key}
                segment={state.draft[key]}
                variant={variant}
                onChange={(text) => store.editSegment(key, text)}
                onAlignChange={(align) => store.setAlign(key, align)}
              />
            ))}

            <section className="save-box">
              <input
                value={versionName}
                onChange={(e) => setVersionName(e.target.value)}
                placeholder="给这份校样命名，如：送审一稿"
                aria-label="校样版本名"
              />
              <button type="button" className="btn btn-primary" onClick={saveNamedVersion}>
                存为命名校样
              </button>
            </section>
          </div>

          <aside className="preview-pane">
            <h2>{LAYOUTS[variant].label}章面预览</h2>
            <MedalSvg proof={state.draft} variant={variant} size={PREVIEW_SIZE} />
            <ul className="fit-summary">
              {SEGMENT_KEYS.map((key) => {
                const f = fits[key];
                const limit = LAYOUTS[variant].segments[key];
                return (
                  <li key={key} className={f.fits ? '' : 'warn-text'}>
                    {SEGMENT_LABEL[key]}：{f.charCount}/{limit.maxChars} 字 · {f.lineCount}/{limit.maxLines} 行
                    {!f.fits && ' — 放不下'}
                  </li>
                );
              })}
            </ul>
            <div className="preview-dual">
              <span className="muted">另一版式对照（同尺幅）：</span>
              <MedalSvg
                proof={state.draft}
                variant={variant === 'standard' ? 'narrow' : 'standard'}
                size={180}
              />
            </div>
          </aside>
        </main>
      )}

      {mode === 'compare' && (
        <main className="compare-pane">
          <div className="compare-selects">
            <label>
              左侧校样
              <select value={compareLeftId} onChange={(e) => setCompareLeftId(e.target.value)}>
                {state.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              右侧校样
              <select value={compareRightId} onChange={(e) => setCompareRightId(e.target.value)}>
                {state.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="variant-switch">
              {(['standard', 'narrow'] as Variant[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`chip ${variant === v ? 'chip-on' : ''}`}
                  onClick={() => setVariant(v)}
                >
                  {LAYOUTS[v].label}
                </button>
              ))}
            </div>
          </div>

          {leftVersion && rightVersion && (
            <VersionCompare
              left={{ name: leftVersion.name, proof: leftVersion.proof }}
              right={{ name: rightVersion.name, proof: rightVersion.proof }}
              variant={variant}
              highlight={highlight}
              onHighlight={setHighlight}
            />
          )}
        </main>
      )}

      <section className="version-list">
        <h2>命名校样（{state.versions.length}）</h2>
        {state.versions.length === 0 && <p className="muted">还没有命名校样。</p>}
        <div className="version-cards">
          {[...state.versions]
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((v) => (
              <article key={v.id} className="version-card">
                <header>
                  <strong>{v.name}</strong>
                  {state.lastSavedVersionId === v.id && <span className="tag tag-current">当前保存点</span>}
                </header>
                <p className="muted">{describeVersion(v)}</p>
                <ul className="version-segs">
                  {SEGMENT_KEYS.map((key) => (
                    <li key={key}>
                      {SEGMENT_LABEL[key]}：
                      {v.proof[key].text.trim() === '' ? (
                        <em className="warn">无</em>
                      ) : (
                        v.proof[key].text.replace(/\n/g, ' / ')
                      )}
                    </li>
                  ))}
                </ul>
                <div className="btn-row wrap">
                  <button type="button" className="btn btn-sm" onClick={() => setRestoreSource(v)}>
                    捡回单段/整面
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      store.replaceDraft(v.proof);
                      setFlash(`草稿已替换为「${v.name}」的内容`);
                    }}
                  >
                    载入草稿
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setPrintVersion(v)}>
                    打印留存页
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => {
                      if (window.confirm(`确定删除命名校样「${v.name}」？此操作不可恢复。`)) {
                        dispatch({ type: 'deleteVersion', id: v.id });
                      }
                    }}
                  >
                    删除
                  </button>
                </div>
              </article>
            ))}
        </div>
      </section>

      {restoreSource && (
        <RestoreDialog
          source={restoreSource}
          currentDraft={state.draft}
          variant={variant}
          onClose={() => setRestoreSource(null)}
          onConfirm={handleRestoreConfirm}
        />
      )}

      {showResume && (
        <ResumeDialog
          state={state}
          lastVersionProof={lastVersion ? lastVersion.proof : null}
          lastVersionName={lastVersion ? lastVersion.name : null}
          variant={variant}
          onKeepDraft={() => {
            dispatch({ type: 'markResumeHandled' });
            setShowResume(false);
          }}
          onLoadVersion={(proof) => {
            store.replaceDraft(proof);
            dispatch({ type: 'markResumeHandled' });
            setShowResume(false);
            setFlash('已载入最近一份命名校样，未保存草稿已按你的选择放弃');
          }}
        />
      )}
    </div>
  );
}
