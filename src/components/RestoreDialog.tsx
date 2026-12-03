import { useMemo, useState } from 'react';
import type { NamedVersion, ProofData, SegmentKey, Variant } from '../types';
import { SEGMENT_KEYS, SEGMENT_LABEL } from '../types';
import { cloneProof } from '../storage';
import { isSegmentEmpty } from '../layout';
import { MedalSvg } from './MedalSvg';
import { VersionCompare } from './VersionCompare';

const PREVIEW_SIZE = 240;

interface RestoreDialogProps {
  source: NamedVersion;
  currentDraft: ProofData;
  variant: Variant;
  onClose: () => void;
  onConfirm: (nextDraft: ProofData, restoredKeys: SegmentKey[], missingKeys: SegmentKey[]) => void;
}

/** 计算应用捡回选择后的草稿（纯函数，只在预览里用，确认前不动真草稿） */
export function buildPreview(draft: ProofData, source: ProofData, keys: SegmentKey[]): ProofData {
  const next = cloneProof(draft);
  for (const key of keys) {
    next[key] = { ...source[key] };
  }
  return next;
}

export function RestoreDialog({ source, currentDraft, variant, onClose, onConfirm }: RestoreDialogProps) {
  const [picked, setPicked] = useState<Set<SegmentKey>>(new Set());
  const [ackMissing, setAckMissing] = useState(false);
  const whole = picked.size === SEGMENT_KEYS.length;
  const none = picked.size === 0;

  const toggle = (key: SegmentKey) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setAckMissing(false);
  };

  const toggleWhole = () => {
    setPicked(whole ? new Set() : new Set(SEGMENT_KEYS));
    setAckMissing(false);
  };

  const pickedKeys = useMemo(() => SEGMENT_KEYS.filter((k) => picked.has(k)), [picked]);
  const preview = useMemo(
    () => buildPreview(currentDraft, source.proof, pickedKeys),
    [currentDraft, source, pickedKeys],
  );
  // 旧版缺失、却又被勾选捡回的段：会用空内容盖掉当前草稿，必须说清楚
  const missingPicked = pickedKeys.filter((k) => isSegmentEmpty(source.proof[k].text));
  const blockedByMissing = missingPicked.length > 0 && !ackMissing;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={`从 ${source.name} 捡回`}>
      <div className="modal modal-wide">
        <header className="modal-head">
          <h2>从「{source.name}」捡回文字</h2>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
        </header>

        <div className="restore-picker">
          <label className={`pick-card pick-all ${whole ? 'pick-on' : ''}`}>
            <input type="checkbox" checked={whole} onChange={toggleWhole} />
            <strong>整面捡回</strong>
            <span className="muted">三段全部用该版本替换当前草稿</span>
          </label>
          {SEGMENT_KEYS.map((key) => {
            const missing = isSegmentEmpty(source.proof[key].text);
            return (
              <label key={key} className={`pick-card ${picked.has(key) ? 'pick-on' : ''}`}>
                <input type="checkbox" checked={picked.has(key)} onChange={() => toggle(key)} />
                <strong>{SEGMENT_LABEL[key]}</strong>
                <span className="pick-preview">
                  {missing ? (
                    <em className="warn">该版本没有这一段</em>
                  ) : (
                    source.proof[key].text.replace(/\n/g, ' / ')
                  )}
                </span>
              </label>
            );
          })}
        </div>

        {missingPicked.length > 0 && (
          <div className="warning-box" role="alert">
            <strong>注意：</strong>
            「{source.name}」里 {missingPicked.map((k) => SEGMENT_LABEL[k]).join('、')}
            是空的。确认捡回会用空白覆盖当前草稿里对应段落：
            <ul>
              {missingPicked.map((k) => (
                <li key={k}>
                  {SEGMENT_LABEL[k]}：当前为
                  {isSegmentEmpty(currentDraft[k].text)
                    ? '空（覆盖后仍为空）'
                    : `“${currentDraft[k].text.replace(/\n/g, ' / ')}”，覆盖后变空`}
                </li>
              ))}
            </ul>
            <label className="ack-line">
              <input type="checkbox" checked={ackMissing} onChange={(e) => setAckMissing(e.target.checked)} />
              我已了解上述覆盖后果，仍要捡回这些空段
            </label>
          </div>
        )}

        {!none && (
          <div className="restore-preview">
            <h3>对当前草稿的影响预览（确认前不会改动草稿）</h3>
            <VersionCompare
              left={{ name: '当前草稿', proof: currentDraft }}
              right={{ name: `捡回后（来自 ${source.name}）`, proof: preview }}
              variant={variant}
              highlight={pickedKeys.length === 1 ? pickedKeys[0] : null}
              onHighlight={() => undefined}
            />
            <div className="medal-row">
              <figure className="compare-card">
                <figcaption>捡回后章面（{variant === 'narrow' ? '窄边' : '常规边'}）</figcaption>
                <MedalSvg proof={preview} variant={variant} size={PREVIEW_SIZE} />
              </figure>
            </div>
          </div>
        )}

        <footer className="modal-foot">
          <span className="muted">{none ? '请至少选择一段' : `已选 ${picked.size} 段`}</span>
          <div className="btn-row">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={none || blockedByMissing}
              title={blockedByMissing ? '请先勾选确认覆盖后果' : undefined}
              onClick={() => onConfirm(preview, pickedKeys, missingPicked)}
            >
              确认捡回
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
