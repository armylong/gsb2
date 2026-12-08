import dayjs from 'dayjs';

export const SEVERITY = {
  normal: { label: '正常', tone: 'ok' },
  watch: { label: '关注', tone: 'warn' },
  repair: { label: '需维修', tone: 'danger' },
  closed: { label: '封闭', tone: 'muted' },
};

export const CONDITION_BANDS = [
  { min: 90, key: 'normal', text: '一类' },
  { min: 75, key: 'watch', text: '二类' },
  { min: 55, key: 'repair', text: '三类' },
  { min: 0, key: 'closed', text: '四类' },
];

export function severityOf(score) {
  for (const band of CONDITION_BANDS) {
    if (score >= band.min) return band;
  }
  return CONDITION_BANDS[CONDITION_BANDS.length - 1];
}

export function conditionLabel(score) {
  const band = severityOf(score);
  return `${band.text} · ${SEVERITY[band.key].label}（${score} 分）`;
}

export function conditionTone(score) {
  return SEVERITY[severityOf(score).key].tone;
}

export function dateLabel(iso) {
  return dayjs(iso).format('YYYY[ 年 ]M[ 月 ]D[ 日 ]');
}

export function daysUntil(iso) {
  return dayjs(iso).startOf('day').diff(dayjs().startOf('day'), 'day');
}

export function spanLabel(record) {
  if (record.span >= 100) return `${(record.span / 100).toFixed(1)} 百米`;
  return `${record.span} 米`;
}

export function loadRatio(record) {
  return Math.min(100, Math.round((record.daily / record.capacity) * 100));
}

export function statusRows(records) {
  return records.map((r) => ({
    id: r.id,
    name: r.name,
    type: r.type,
    condition: conditionLabel(r.condition),
    tone: conditionTone(r.condition),
    span: spanLabel(r),
    load: `${loadRatio(r)}%`,
    next: dateLabel(r.next),
    days: daysUntil(r.next),
    crew: r.crew,
  }));
}
