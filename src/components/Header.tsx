import { useRef, useState } from 'react';
import type { ProfileId } from '../types';
import {
  ApertureIcon,
  DownloadIcon,
  UploadIcon,
  ResetIcon,
  UndoIcon,
  RedoIcon,
  SplitIcon,
  WideIcon,
  NarrowIcon,
} from './icons';

export type ViewMode = 'both' | ProfileId;

interface HeaderProps {
  viewMode: ViewMode;
  onViewModeChange: (m: ViewMode) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onExport: () => void;
  onImportFile: (file: File) => void;
  onReset: () => void;
  exhibitionTitle: string;
  groupCount: number;
  photoCount: number;
}

export function Header({
  viewMode,
  onViewModeChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onExport,
  onImportFile,
  onReset,
  exhibitionTitle,
  groupCount,
  photoCount,
}: HeaderProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const resetTimer = useRef<number | null>(null);

  const handleResetClick = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
      resetTimer.current = window.setTimeout(() => setConfirmReset(false), 3200);
      return;
    }
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    setConfirmReset(false);
    onReset();
  };

  return (
    <header className="app-header">
      <div className="app-header__brand">
        <span className="app-header__logo">
          <ApertureIcon size={22} />
        </span>
        <div>
          <h1>影展版面编排台</h1>
          <p title={exhibitionTitle}>
            《{exhibitionTitle}》 · {groupCount} 组 / {photoCount} 张编号样图 · 本地编排
          </p>
        </div>
      </div>

      <div className="app-header__controls">
        <div className="view-switch" role="group" aria-label="预览视图">
          <ViewButton active={viewMode === 'both'} onClick={() => onViewModeChange('both')} label="双预览对比" icon={<SplitIcon size={15} />} />
          <ViewButton active={viewMode === 'wide'} onClick={() => onViewModeChange('wide')} label="宽屏" icon={<WideIcon size={15} />} />
          <ViewButton active={viewMode === 'narrow'} onClick={() => onViewModeChange('narrow')} label="窄屏" icon={<NarrowIcon size={15} />} />
        </div>

        <div className="header-divider" />

        <div className="history-btns">
          <button type="button" className="icon-btn icon-btn--light" onClick={onUndo} disabled={!canUndo} aria-label="撤销 (Ctrl+Z)" title="撤销 Ctrl+Z" data-focus-key="undo-btn">
            <UndoIcon size={17} />
          </button>
          <button type="button" className="icon-btn icon-btn--light" onClick={onRedo} disabled={!canRedo} aria-label="重做 (Ctrl+Shift+Z)" title="重做 Ctrl+Shift+Z" data-focus-key="redo-btn">
            <RedoIcon size={17} />
          </button>
        </div>

        <div className="header-divider" />

        <button type="button" className="btn btn--ghost btn--light" onClick={handleResetClick} data-focus-key="reset-btn">
          <ResetIcon size={15} />
          {confirmReset ? '再点一次确认重置' : '重置样例'}
        </button>

        <button
          type="button"
          className="btn btn--ghost btn--light"
          onClick={() => fileInputRef.current?.click()}
          data-focus-key="import-btn"
        >
          <UploadIcon size={15} />
          导入布局
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          className="visually-hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onImportFile(file);
            e.target.value = '';
          }}
        />

        <button type="button" className="btn btn--primary" onClick={onExport} data-focus-key="export-btn">
          <DownloadIcon size={15} />
          导出布局数据
        </button>
      </div>
    </header>
  );
}

function ViewButton({ active, onClick, label, icon }: { active: boolean; onClick: () => void; label: string; icon: React.ReactNode }) {
  return (
    <button
      type="button"
      className={`view-switch__btn ${active ? 'is-active' : ''}`}
      aria-pressed={active}
      onClick={onClick}
      data-focus-key={`view-${label}`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
