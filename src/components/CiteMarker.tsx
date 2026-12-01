import type { NumberingResult, GroupView, GroupItemState } from '../engine/numbering';
import { IconMove, IconAlert } from './icons';

interface CiteMarkerProps {
  view: GroupView;
  /** 初始原稿编号结果，用于判断“变号”。 */
  baseline: NumberingResult;
  focusCanonicalId: string | null;
  flashingGroupId: string | null;
  onLocateItem: (itemId: string) => void;
  onOpenMove: (groupId: string) => void;
}

/** 某条引用相对初始原稿是否变号（合并别名按原始 refId 对照基线）。 */
function itemOldNumber(item: GroupItemState, baseline: NumberingResult): number | undefined {
  return baseline.numberByRef.get(item.rawRefId);
}

function itemIsChanged(item: GroupItemState, baseline: NumberingResult): boolean {
  if (item.number === undefined) return false;
  const old = itemOldNumber(item, baseline);
  return old !== undefined && old !== item.number;
}

function runTooltip(
  runNumbers: number[],
  items: GroupItemState[],
  baseline: NumberingResult,
): string {
  const lines: string[] = [];
  for (const n of runNumbers) {
    const state = items.find((it) => it.number === n);
    if (!state?.entry) continue;
    const old = state ? itemOldNumber(state, baseline) : undefined;
    const edition = state.entry.edition ? ` ${state.entry.edition}` : '';
    const changed = old !== undefined && old !== n;
    lines.push(
      `[${n}] ${state.entry.author}：《${state.entry.title}》${edition}` +
        (changed ? `（原稿编号 ${old} → 现编号 ${n}，点击定位首次出现）` : '（点击定位首次出现）'),
    );
  }
  return lines.join('\n');
}

/**
 * 文内引用标记：把同组号码按连续游程渲染为 “1-3” / “1,4”，
 * 变号的游程加琥珀色标记；断链条目单独红色提示。
 */
export function CiteMarker({
  view,
  baseline,
  focusCanonicalId,
  flashingGroupId,
  onLocateItem,
  onOpenMove,
}: CiteMarkerProps) {
  const resolvedItems = view.items.filter((it) => !it.missing && it.number !== undefined);
  const missingItems = view.items.filter((it) => it.missing);

  const anyChanged = resolvedItems.some((it) => itemIsChanged(it, baseline));
  const focused = resolvedItems.some((it) => it.canonicalRefId === focusCanonicalId);
  const flashing = flashingGroupId === view.group.id;

  return (
    <span
      className={[
        'cite-marker',
        anyChanged ? 'is-changed' : '',
        focused ? 'is-focused' : '',
        flashing ? 'is-flash' : '',
        missingItems.length > 0 && resolvedItems.length === 0 ? 'cite-marker-all-missing' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      id={`citegroup-${view.group.id}`}
      data-group-id={view.group.id}
    >
      {resolvedItems.length > 0 && <span className="cite-bracket">[</span>}
      {view.runs.map((run, runIndex) => {
        const runItems = run.numbers
          .map((n) => resolvedItems.find((it) => it.number === n))
          .filter((it): it is GroupItemState => Boolean(it));
        const runChanged = runItems.some((it) => itemIsChanged(it, baseline));
        const firstItem = runItems[0];
        const label = run.start === run.end ? String(run.start) : `${run.start}-${run.end}`;
        return (
          <span className="cite-run-wrap" key={`${run.start}-${run.end}`}>
            {runIndex > 0 && <span className="cite-sep">,</span>}
            <button
              type="button"
              className={[
                'cite-num',
                run.end > run.start ? 'cite-num-range' : '',
                runChanged ? 'cite-num-changed' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              title={runTooltip(run.numbers, view.items, baseline)}
              aria-label={`引用编号 ${label}，点击定位该资料第一次出现的位置`}
              onClick={() => {
                if (firstItem) onLocateItem(firstItem.item.id);
              }}
            >
              {label}
              {runChanged && <span className="changed-dot" aria-hidden="true" />}
            </button>
          </span>
        );
      })}
      {resolvedItems.length > 0 && <span className="cite-bracket">]</span>}

      {missingItems.map((it) => {
        const name = it.entry ? `《${it.entry.title}》` : it.rawRefId;
        return (
          <button
            key={it.item.id}
            type="button"
            className="cite-missing"
            title={`该引用指向的资料已从书目删除：${name}。点击定位到此处。`}
            aria-label={`断链引用：资料 ${name} 已删除，点击定位`}
            onClick={() => onLocateItem(it.item.id)}
          >
            <IconAlert size={12} />
            资料已删除
          </button>
        );
      })}

      <button
        type="button"
        className="cite-move-btn"
        title="移动这处引用到其他章节 / 段落"
        aria-label="移动这处引用到其他章节"
        onClick={() => onOpenMove(view.group.id)}
      >
        <IconMove size={12} />
      </button>
    </span>
  );
}

/** 隐藏章节展开后看到的标记：不参与编号，仅提示状态并保留移动入口。 */
export function HiddenCiteMarker({
  groupId,
  labels,
  onOpenMove,
}: {
  groupId: string;
  labels: string[];
  onOpenMove: (groupId: string) => void;
}) {
  return (
    <span className="cite-marker cite-marker-hidden" id={`citegroup-${groupId}`}>
      <span className="cite-hidden-label" title={labels.join('、')}>
        〔本节隐藏·不计编号{labels.length ? `：${labels.join('、')}` : ''}〕
      </span>
      <button
        type="button"
        className="cite-move-btn"
        title="移动这处引用到其他章节 / 段落"
        aria-label="移动这处引用到其他章节"
        onClick={() => onOpenMove(groupId)}
      >
        <IconMove size={12} />
      </button>
    </span>
  );
}
