import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProfileId } from './types';
import { useExhibition } from './lib/useExhibition';
import { useFocusAnchor } from './lib/useFocusAnchor';
import {
  addPhoto,
  removePhoto,
  renameGroup,
  setWideSpec,
  setNarrowSpec,
  setWideCover,
  relockCover,
  unlockCover,
  resetProfileOrder,
  commitDrop,
  moveGroupAdjacent,
  auditState,
  auditSummary,
  parseImport,
  downloadLayoutJson,
  getGroup,
  getPhoto,
  clamp,
  SPAN_LIMITS,
} from './lib/model';
import type { LastContentChange, LocateRequest, Toast } from './lib/model-types';
import { Header, type ViewMode } from './components/Header';
import { PreviewPane } from './components/PreviewPane';
import { Inspector, type InspectorActions } from './components/Inspector';
import { AuditPanel } from './components/AuditPanel';
import { ToastStack } from './components/Toast';
import { KeyboardIcon, WarnIcon, CheckIcon } from './components/icons';

type SideTab = 'inspect' | 'audit';

export default function App() {
  const { state, commit, replace, reset, undo, redo, canUndo, canRedo } = useExhibition();

  const [viewMode, setViewMode] = useState<ViewMode>('both');
  const [editProfile, setEditProfile] = useState<ProfileId>('wide');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectionSource, setSelectionSource] = useState<ProfileId | null>(null);
  const [locate, setLocate] = useState<LocateRequest | null>(null);
  const [sideTab, setSideTab] = useState<SideTab>('inspect');
  const [wideFrameWidth, setWideFrameWidth] = useState(1080);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [lastChange, setLastChange] = useState<LastContentChange | null>(null);

  const toastSeq = useRef(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const { anchor, reflow } = useFocusAnchor(stageRef);

  const auditItems = useMemo(() => auditState(state), [state]);
  const audit = useMemo(() => auditSummary(auditItems), [auditItems]);
  const photoCount = useMemo(() => state.groups.reduce((n, g) => n + g.photos.length, 0), [state]);

  const notify = useCallback((kind: Toast['kind'], text: string) => {
    toastSeq.current += 1;
    const id = toastSeq.current;
    setToasts((t) => [...t.slice(-3), { id, kind, text }]);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  // ------------------------------------------------------------- 选择与定位
  const handleSelect = useCallback((groupId: string, profileId: ProfileId) => {
    setSelectedId(groupId);
    setSelectionSource(profileId);
    setEditProfile(profileId);
  }, []);

  const locateGroup = useCallback(
    (req: Omit<LocateRequest, 'nonce'> & { openInspector?: boolean }) => {
      setLocate({ ...req, nonce: Date.now() * 1000 + Math.floor(Math.random() * 1000) });
      setSelectedId(req.groupId);
      setSelectionSource(req.profileId);
      setEditProfile(req.profileId);
      if (req.openInspector) setSideTab('inspect');
      setViewMode((v) => (v === 'both' ? 'both' : req.profileId));
    },
    [],
  );

  const handleViewModeChange = useCallback((m: ViewMode) => {
    setViewMode(m);
    if (m !== 'both') setEditProfile(m);
  }, []);

  const handleEditProfileChange = useCallback(
    (p: ProfileId) => {
      setEditProfile(p);
      setViewMode((v) => (v === 'both' ? 'both' : p));
    },
    [],
  );

  // ------------------------------------------------------------- 拖拽 / 键盘移动
  const handleCommitDrop = useCallback(
    (pid: ProfileId, gid: string, rawGap: number) => {
      const { state: next, resolution } = commitDrop(state, pid, gid, rawGap);
      if (next !== state) commit(next);
      const g = getGroup(state, gid);
      if (resolution.blocked && resolution.message) {
        notify('warn', resolution.message);
      } else if (resolution.changed) {
        notify('success', `已把《${g?.title ?? gid}》移到第 ${resolution.newOrder.indexOf(gid) + 1} 位`);
      }
    },
    [state, commit, notify],
  );

  const handleMoveAdjacent = useCallback(
    (pid: ProfileId, gid: string, dir: -1 | 1) => {
      const result = moveGroupAdjacent(state, pid, gid, dir);
      if (result.moved) {
        commit(result.state);
      } else if (result.blocked) {
        notify('warn', result.blocked);
      }
    },
    [state, commit, notify],
  );

  const handleSpanStep = useCallback(
    (pid: ProfileId, gid: string, delta: number) => {
      if (pid !== 'wide') return;
      const spec = state.wide.specs[gid];
      if (!spec) return;
      if (spec.mode === 'thumb-grid') {
        const v = clamp(spec.thumbSpan + delta, SPAN_LIMITS.thumb.min, SPAN_LIMITS.thumb.max);
        if (v === spec.thumbSpan) {
          notify('warn', `小图列宽已到边界(${v} 列)`);
          return;
        }
        commit(setWideSpec(state, gid, { thumbSpan: v }));
      } else {
        const v = clamp(spec.coverSpan + delta, SPAN_LIMITS.cover.min, SPAN_LIMITS.cover.max);
        if (v === spec.coverSpan) {
          notify('warn', `封面列宽已到边界(${v} 列)`);
          return;
        }
        commit(setWideSpec(state, gid, { coverSpan: v }));
      }
    },
    [state, commit, notify],
  );

  // ------------------------------------------------------------- 内容编辑
  const handleRename = useCallback(
    (gid: string, title: string) => commit(renameGroup(state, gid, title)),
    [state, commit],
  );

  const handleAddPhoto = useCallback(
    (gid: string) => {
      const g = getGroup(state, gid);
      if (!g) return;
      const next = addPhoto(state, gid);
      const added = getGroup(next, gid)?.photos[getGroup(next, gid)!.photos.length - 1];
      commit(next);
      setLastChange({ kind: 'add', groupId: gid, groupTitle: g.title, photoNo: added?.no, at: Date.now() });
      notify('success', `已给《${g.title}》新增 #${String(added?.no ?? '?').padStart(2, '0')} 同标题色块, 两个尺寸按各自摆法继承`);
    },
    [state, commit, notify],
  );

  const handleRemovePhoto = useCallback(
    (gid: string, pid: string) => {
      const g = getGroup(state, gid);
      const p = g ? getPhoto(g, pid) : undefined;
      if (!g || !p) return;
      if (g.photos.length <= 1) {
        notify('warn', '每组至少保留一张图');
        return;
      }
      commit(removePhoto(state, gid, pid));
      setLastChange({ kind: 'remove', groupId: gid, groupTitle: g.title, photoNo: p.no, at: Date.now() });
      notify('info', `已从公共组撤除《${g.title}》#${String(p.no).padStart(2, '0')}; 打开「差异与继承」查看各尺寸影响`);
    },
    [state, commit, notify],
  );

  const inspectorActions: InspectorActions = {
    onRename: handleRename,
    onAddPhoto: handleAddPhoto,
    onRemovePhoto: handleRemovePhoto,
    onWidePatch: (gid, patch) => commit(setWideSpec(state, gid, patch)),
    onNarrowPatch: (gid, patch) => commit(setNarrowSpec(state, gid, patch)),
    onSetCover: (gid, pid) => commit(setWideCover(state, gid, pid)),
    onRelock: (gid, pid) => {
      commit(relockCover(state, gid, pid));
      const g = getGroup(state, gid);
      const p = g ? getPhoto(g, pid) : undefined;
      notify('success', `已把 #${String(p?.no ?? '?').padStart(2, '0')} 重新设为《${g?.title ?? ''}》的锁定封面, 宽屏固定位恢复`);
    },
    onUnlock: (gid) => {
      commit(unlockCover(state, gid));
      notify('info', '已解除锁定封面; 该组在宽屏不再占据固定首位约束');
    },
    onMoveAdjacent: handleMoveAdjacent,
    onSelectGroup: (gid) => handleSelect(gid, editProfile),
  };

  const handleResetOrder = useCallback(
    (pid: ProfileId) => {
      commit(resetProfileOrder(state, pid));
      notify('success', `${pid === 'wide' ? '宽屏' : '窄屏'}顺序已恢复为共同布局`);
    },
    [state, commit, notify],
  );

  // ------------------------------------------------------------- 变更模拟按钮
  const findGroupByTitle = (title: string) =>
    state.groups.find((g) => g.title === title) ?? state.groups.find((g) => g.id === 'g-mist' && title.includes('雾'));

  const handleScenarioAdd = useCallback(() => {
    const g = findGroupByTitle('雾中君山');
    if (!g) {
      notify('error', '当前数据里没有《雾中君山》样例组, 可先「重置样例」');
      return;
    }
    handleAddPhoto(g.id);
  }, [state.groups, handleAddPhoto, notify]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleScenarioRemoveLock = useCallback(() => {
    const locked = state.groups.find((g) => g.lockedCoverPhotoId);
    if (!locked || !locked.lockedCoverPhotoId) {
      notify('info', '当前没有含锁定封面的组(或锁定封面已被撤除), 可在核对清单里重新指定');
      return;
    }
    const stillExists = locked.photos.some((p) => p.id === locked.lockedCoverPhotoId);
    if (!stillExists) {
      notify('info', `《${locked.title}》的锁定封面此前已撤除, 请在核对清单中点击定位并修复`);
      setSideTab('audit');
      return;
    }
    handleRemovePhoto(locked.id, locked.lockedCoverPhotoId);
  }, [state.groups, handleRemovePhoto, notify]);

  // ------------------------------------------------------------- 导入 / 导出 / 重置
  const handleExport = useCallback(() => {
    try {
      downloadLayoutJson(state);
      notify('success', '布局数据已导出为 JSON(含两组顺序与各自特殊摆法)');
    } catch (e) {
      notify('error', `导出失败: ${(e as Error).message}`);
    }
  }, [state, notify]);

  const handleImportFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const result = parseImport(text);
        if (!result.ok) {
          notify('error', `导入失败: ${result.error}`);
          return;
        }
        replace(result.state);
        setSelectedId(null);
        setSelectionSource(null);
        setLocate(null);
        setLastChange(null);
        setSideTab('inspect');
        notify('success', `已读回《${result.state.exhibitionTitle}》: ${result.state.groups.length} 个组, 宽/窄两边顺序及特殊摆法均已还原`);
      } catch (e) {
        notify('error', `读取文件失败: ${(e as Error).message}`);
      }
    },
    [replace, notify],
  );

  const handleResetAll = useCallback(() => {
    reset();
    setSelectedId(null);
    setSelectionSource(null);
    setLocate(null);
    setLastChange(null);
    setSideTab('inspect');
    setViewMode('both');
    setEditProfile('wide');
    notify('info', '已恢复内置样例(5 组 / 17 张编号色块, 含同标题系列与锁定封面组)');
  }, [reset, notify]);

  // ------------------------------------------------------------- 全局快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  const showWide = viewMode === 'both' || viewMode === 'wide';
  const showNarrow = viewMode === 'both' || viewMode === 'narrow';

  return (
    <div className="app-shell">
      <Header
        viewMode={viewMode}
        onViewModeChange={handleViewModeChange}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={undo}
        onRedo={redo}
        onExport={handleExport}
        onImportFile={handleImportFile}
        onReset={handleResetAll}
        exhibitionTitle={state.exhibitionTitle}
        groupCount={state.groups.length}
        photoCount={photoCount}
      />

      <main className="workspace">
        <div className="stage-column">
          <div className="preview-stage" ref={stageRef}>
            {showWide && (
              <PreviewPane
                profileId="wide"
                state={state}
                selectedId={selectedId}
                selectionSource={selectionSource}
                locate={locate}
                wideFrameWidth={wideFrameWidth}
                onFrameWidthChange={setWideFrameWidth}
                onSelect={handleSelect}
                onCommitDrop={handleCommitDrop}
                onMoveAdjacent={handleMoveAdjacent}
                onSpanStep={handleSpanStep}
                onDragStartBlocked={(msg) => notify('warn', msg)}
              />
            )}
            {showNarrow && (
              <PreviewPane
                profileId="narrow"
                state={state}
                selectedId={selectedId}
                selectionSource={selectionSource}
                locate={locate}
                wideFrameWidth={wideFrameWidth}
                onFrameWidthChange={setWideFrameWidth}
                onSelect={handleSelect}
                onCommitDrop={handleCommitDrop}
                onMoveAdjacent={handleMoveAdjacent}
                onSpanStep={handleSpanStep}
                onDragStartBlocked={(msg) => notify('warn', msg)}
              />
            )}
          </div>

          <StatusBar anchorLabel={anchor?.label ?? null} reflowCount={reflow.count} reflowAt={reflow.at} reviewCount={audit.review} />
        </div>

        <aside className="side-panel" aria-label="编排与核对面板">
          <div className="side-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={sideTab === 'inspect'}
              className={`side-tabs__btn ${sideTab === 'inspect' ? 'is-active' : ''}`}
              onClick={() => setSideTab('inspect')}
              data-focus-key="side-tab-inspect"
            >
              组属性
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sideTab === 'audit'}
              className={`side-tabs__btn ${sideTab === 'audit' ? 'is-active' : ''}`}
              onClick={() => setSideTab('audit')}
              data-focus-key="side-tab-audit"
            >
              差异与继承
              <span className={`side-tabs__badge ${audit.review > 0 ? 'is-review' : ''}`}>{audit.review}</span>
            </button>
          </div>
          <div className="side-content">
            {sideTab === 'inspect' ? (
              <Inspector
                state={state}
                selectedGroupId={selectedId}
                editProfile={editProfile}
                onEditProfileChange={handleEditProfileChange}
                actions={inspectorActions}
              />
            ) : (
              <AuditPanel
                state={state}
                lastChange={lastChange}
                onLocate={locateGroup}
                onResetOrder={handleResetOrder}
                onScenarioAdd={handleScenarioAdd}
                onScenarioRemoveLock={handleScenarioRemoveLock}
              />
            )}
          </div>
        </aside>
      </main>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

function StatusBar({
  anchorLabel,
  reflowCount,
  reflowAt,
  reviewCount,
}: {
  anchorLabel: string | null;
  reflowCount: number;
  reflowAt: number;
  reviewCount: number;
}) {
  return (
    <footer className="status-bar">
      <span className="status-bar__item" title="键盘焦点当前锚定的稳定元素(按 id 而非行列坐标)">
        <KeyboardIcon size={14} />
        焦点锚定: <strong>{anchorLabel ?? '—'}</strong>
      </span>
      <span className="status-bar__sep" />
      <span className="status-bar__item" title="窗口缩放 / 预览宽度变化触发的换行重排次数; 焦点按稳定 key 跟随, 不会留在旧坐标">
        <CheckIcon size={13} />
        换行重排 {reflowCount} 次{reflowAt ? ` · 最近 ${new Date(reflowAt).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}
      </span>
      <span className="status-bar__sep" />
      <span className={`status-bar__item ${reviewCount > 0 ? 'is-warn' : ''}`}>
        {reviewCount > 0 ? <WarnIcon size={13} /> : <CheckIcon size={13} />}
        继承核对: {reviewCount > 0 ? `${reviewCount} 项需人工核对` : '全部可继承'}
      </span>
      <span className="status-bar__spacer" />
      <span className="status-bar__hint">拖拽组标题栏排序 · 锁定封面会吸附最近可放位 · 数据仅存于本地, 用导出/导入留存</span>
    </footer>
  );
}
