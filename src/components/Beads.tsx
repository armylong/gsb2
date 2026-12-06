import { COLOR_HEX, COLOR_LABEL, COLORS, BoxState } from '../rule';

/** 一串彩色圆点，直观表示盒子里有什么 */
export function Beads({ box }: { box: BoxState }) {
  const beads: string[] = [];
  for (const c of COLORS) {
    for (let i = 0; i < box[c]; i++) beads.push(c);
  }
  if (beads.length === 0) return <span className="beads-empty">（空）</span>;
  return (
    <span className="beads">
      {beads.map((c, i) => (
        <span
          key={i}
          className="bead"
          style={{ background: COLOR_HEX[c as keyof typeof COLOR_HEX] }}
          title={COLOR_LABEL[c as keyof typeof COLOR_HEX]}
        />
      ))}
    </span>
  );
}

export function ColorChip({ color }: { color: keyof typeof COLOR_LABEL }) {
  return (
    <span className="color-chip" style={{ background: COLOR_HEX[color] }}>
      {COLOR_LABEL[color]}
    </span>
  );
}
