import { layout, type Bit, type PosInfo, type SchemeId } from '../lib/hamming';

export type CellMark = 'none' | 'covered' | 'flipped' | 'syndrome' | 'corrected';

interface BitCellProps {
  info: PosInfo;
  value: Bit;
  mark?: CellMark;
  clickable?: boolean;
  active?: boolean;
  dimmed?: boolean;
  onClick?: () => void;
  caption?: string;
}

const ROLE_NAME: Record<string, string> = {
  parity: '校验位',
  overall: '总校验位',
  data: '数据位',
};

export function BitCell({ info, value, mark = 'none', clickable, active, dimmed, onClick, caption }: BitCellProps) {
  const classes = ['bitcell', `role-${info.role}`, `mark-${mark}`];
  if (clickable) classes.push('clickable');
  if (active) classes.push('active');
  if (dimmed) classes.push('dimmed');
  return (
    <button
      type="button"
      className={classes.join(' ')}
      onClick={clickable ? onClick : undefined}
      disabled={!clickable}
      aria-pressed={active}
    >
      <span className="bitcell-pos">{info.pos}</span>
      <span className="bitcell-value">{value}</span>
      <span className="bitcell-label">{info.label}</span>
      {caption && <span className="bitcell-caption">{caption}</span>}
    </button>
  );
}

interface BitRowProps {
  scheme: SchemeId;
  word: Bit[];
  marks?: Map<number, CellMark>;
  clickableParity?: boolean;
  activeParity?: number | null;
  dimmedPositions?: number[];
  onParityClick?: (pos: number) => void;
}

export function BitRow({
  scheme,
  word,
  marks,
  clickableParity,
  activeParity,
  dimmedPositions,
  onParityClick,
}: BitRowProps) {
  const infos = layout(scheme);
  return (
    <div className="bitrow" role="list" aria-label="完整码字">
      {infos.map((info) => {
        const isParity = info.role !== 'data';
        return (
          <BitCell
            key={info.pos}
            info={info}
            value={word[info.pos] as Bit}
            mark={marks?.get(info.pos) ?? 'none'}
            clickable={clickableParity && isParity}
            active={activeParity === info.pos}
            dimmed={dimmedPositions?.includes(info.pos)}
            onClick={() => onParityClick?.(info.pos)}
            caption={ROLE_NAME[info.role]}
          />
        );
      })}
    </div>
  );
}
