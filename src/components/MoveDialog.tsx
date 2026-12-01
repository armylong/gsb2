import { useMemo, useState } from 'react';
import type { DocState } from '../types';
import { findGroupLocation } from '../state/reducer';
import { paragraphPlainText } from '../data/seed';
import type { NumberingResult } from '../engine/numbering';
import { Modal } from './Modal';
import { IconMove } from './icons';

interface MoveDialogProps {
  doc: DocState;
  groupId: string;
  numbering: NumberingResult;
  onClose: () => void;
  onMoveItem: (itemId: string, targetSectionId: string, targetParagraphId: string) => void;
}

interface Target {
  sectionId: string;
  paragraphId: string;
}

export function MoveDialog({ doc, groupId, numbering, onClose, onMoveItem }: MoveDialogProps) {
  const location = useMemo(() => findGroupLocation(doc, groupId), [doc, groupId]);

  const refLabel = (refId: string): string => {
    const active = doc.refs.find((r) => r.id === refId);
    if (active) return `《${active.title}》${active.edition}`;
    const ghost = doc.deletedRefs.find((r) => r.id === refId);
    if (ghost) return `《${ghost.title}》${ghost.edition}（已删除）`;
    return refId;
  };

  const defaultTargetFor = (currentSectionId: string): Target => {
    const targetSection = doc.sections.find((s) => s.id !== currentSectionId) ?? doc.sections[0];
    const targetParagraph = targetSection?.paragraphs[0];
    return {
      sectionId: targetSection?.id ?? currentSectionId,
      paragraphId: targetParagraph?.id ?? '',
    };
  };

  const [targets, setTargets] = useState<Record<string, Target>>(() => {
    const init: Record<string, Target> = {};
    if (location) {
      for (const item of location.group.items) init[item.id] = defaultTargetFor(location.section.id);
    }
    return init;
  });

  if (!location) {
    return (
      <Modal title="移动引用" onClose={onClose}>
        <p className="card-hint">没有找到这处引用，它可能已被移动或移除。</p>
      </Modal>
    );
  }

  const groupView = numbering.groups.get(groupId);
  const currentSection = location.section;

  const changeSection = (itemId: string, sectionId: string) => {
    const sec = doc.sections.find((s) => s.id === sectionId);
    setTargets((t) => ({
      ...t,
      [itemId]: { sectionId, paragraphId: sec?.paragraphs[0]?.id ?? '' },
    }));
  };

  return (
    <Modal
      title="把引用移动到另一节"
      subtitle={`当前位置：${currentSection.title} · 第 ${
        currentSection.paragraphs.findIndex((p) => p.id === location.paragraphId) + 1
      } 段。移动后编号与末尾资料表会立即重算。`}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          关闭
        </button>
      }
    >
      <div className="move-list">
        {location.group.items.map((item) => {
          const state = groupView?.items.find((x) => x.item.id === item.id);
          const target = targets[item.id] ?? defaultTargetFor(currentSection.id);
          const targetSection = doc.sections.find((s) => s.id === target.sectionId);
          return (
            <div className="move-item" key={item.id}>
              <div className="move-item-head">
                <span className={`move-current-num${state?.missing ? ' is-missing' : ''}`}>
                  {state?.missing ? '断链' : state?.number ? `[${state.number}]` : '[—]'}
                </span>
                <span className="move-ref-label">{refLabel(item.refId)}</span>
              </div>
              <div className="move-controls">
                <label className="move-field">
                  <span>目标章节</span>
                  <select
                    value={target.sectionId}
                    onChange={(e) => changeSection(item.id, e.target.value)}
                    aria-label="选择目标章节"
                  >
                    {doc.sections.map((s, i) => (
                      <option value={s.id} key={s.id}>
                        {i + 1}. {s.title}
                        {s.hidden ? '（隐藏中）' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="move-field">
                  <span>目标段落</span>
                  <select
                    value={target.paragraphId}
                    onChange={(e) => setTargets((t) => ({ ...t, [item.id]: { ...target, paragraphId: e.target.value } }))}
                    aria-label="选择目标段落"
                  >
                    {targetSection?.paragraphs.map((p, i) => (
                      <option value={p.id} key={p.id}>
                        第 {i + 1} 段：{paragraphPlainText(p).replace(/⟦[^⟧]+⟧/g, '〔引〕').slice(0, 22)}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!target.paragraphId}
                  onClick={() => onMoveItem(item.id, target.sectionId, target.paragraphId)}
                >
                  <IconMove size={14} /> 移动
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <p className="card-hint">
        引用会作为一组标记放到目标段落末尾；引用实例本身的身份与原始书目来源保持不变，合并撤回时也能准确还原。
      </p>
    </Modal>
  );
}
