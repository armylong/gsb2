import { useWorkspace } from '../workspace';
import {
  buildColumnOptions,
  carryMapping,
  headerFields,
  ROLE_KEYS,
  ROLE_LABEL,
  type RoleKey,
  type RoleMapping,
} from '../lib/model';
import { Badge, Button, Card, EmptyState, Select, cx } from './ui';

export function MappingStep() {
  const { sources, parsed, activeSource, setMappingRole, applyMapping, applyMappingByName, goStep } = useWorkspace();
  const id = activeSource;
  const source = sources[id];
  const result = parsed[id];

  if (!source.rawText || !result) {
    return (
      <Card>
        <EmptyState
          icon={<IconColumns />}
          title={`稿 ${id} 还没有原稿`}
          desc="先到第 1 步载入内置样稿、选择文件或粘贴内容，再把原列对应到日期、样品号和读数。"
          action={<Button variant="primary" onClick={() => goStep(0)}>去第 1 步载入原稿</Button>}
        />
      </Card>
    );
  }

  const options = buildColumnOptions(result);
  const header = headerFields(result);
  const otherId = id === 'A' ? 'B' : 'A';
  const other = sources[otherId];
  const otherParsed = parsed[otherId];
  const otherHeader = otherParsed ? headerFields(otherParsed) : [];
  const hasOtherMapping = other.rawText !== '' && ROLE_KEYS.some((r) => other.mapping[r] !== null);
  const carry = hasOtherMapping ? carryMapping(other.mapping, otherHeader, header) : null;

  const mappedRolesByIndex = new Map<number, RoleKey[]>();
  for (const role of ROLE_KEYS) {
    const idx = source.mapping[role];
    if (idx !== null) {
      const arr = mappedRolesByIndex.get(idx) ?? [];
      arr.push(role);
      mappedRolesByIndex.set(idx, arr);
    }
  }

  const applyAllByPosition = () => {
    const next: RoleMapping = { ...other.mapping };
    applyMapping(id, next);
  };

  return (
    <div>
      {carry && (
        <Card
          className="carry-card"
          title={
            <>
              <IconSwitch />
              切换样稿提醒：稿 {otherId} 的旧对应在稿 {id}（{header.length} 列）上还能不能用？
            </>
          }
          actions={
            <>
              <Button size="sm" onClick={applyAllByPosition}>全部按列位沿用</Button>
              <Button size="sm" variant="primary" onClick={() => applyMappingByName(id, otherId)}>全部按列名重新对应</Button>
            </>
          }
        >
          <p className="hint-text">
            每份稿的对应按<strong>实际列位</strong>各自保存，切换样稿不会互相覆盖。下面逐角色核对旧对应；
            列名相同但位置变了、或新稿多了一列，都会明确标出来。
          </p>
          <div className="carry-list">
            {carry.map((info) => (
              <div className="carry-row" key={info.role}>
                <span className="role-name" style={{ fontSize: 13 }}>{ROLE_LABEL[info.role]}</span>
                <div>
                  <div className="carry-old">
                    旧：第 {info.oldIndex === null ? '—' : info.oldIndex + 1} 列「{info.oldHeader ?? '未对应'}」
                    {info.status === 'identical' && <Badge tone="green" style={{ marginLeft: 8 }}>列位列名都一致，可直接用</Badge>}
                    {info.status === 'position-name-mismatch' && (
                      <Badge tone="amber" style={{ marginLeft: 8 }}>
                        列位还在，但本稿该列是「{info.headerAtOldPosition || '空列名'}」
                      </Badge>
                    )}
                    {info.status === 'position-missing' && (
                      <Badge tone="red" style={{ marginLeft: 8 }}>该列位不存在（本稿只有 {header.length} 列）</Badge>
                    )}
                    {info.status === 'old-unmapped' && <Badge tone="neutral" style={{ marginLeft: 8 }}>旧稿该角色未对应</Badge>}
                  </div>
                  {info.status === 'position-name-mismatch' && info.nameMatchIndex !== null && (
                    <div className="hint-text" style={{ marginTop: 3 }}>
                      本稿中同名「{info.oldHeader}」在第 {info.nameMatchIndex + 1} 列，建议按列名套用。
                    </div>
                  )}
                  {info.status === 'position-missing' && info.nameMatchIndex !== null && (
                    <div className="hint-text" style={{ marginTop: 3 }}>
                      本稿存在同名列「{info.oldHeader}」，位于第 {info.nameMatchIndex + 1} 列。
                    </div>
                  )}
                </div>
                <div className="carry-actions">
                  {info.positionExists && info.oldIndex !== null && (
                    <Button size="sm" onClick={() => setMappingRole(id, info.role, info.oldIndex)}>按列位套用</Button>
                  )}
                  {info.nameMatchIndex !== null && (
                    <Button size="sm" variant="primary" onClick={() => setMappingRole(id, info.role, info.nameMatchIndex)}>
                      按同名列套用（第 {info.nameMatchIndex + 1} 列）
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card
        title={<>列对应 · 稿 {id}</>}
        actions={<Badge tone="teal">对应保存的是列位，不是列名</Badge>}
      >
        <div className="mapping-role-list">
          {ROLE_KEYS.map((role) => {
            const idx = source.mapping[role];
            const option = idx === null ? null : options[idx];
            const outOfRange = idx !== null && (idx >= header.length || idx < 0);
            return (
              <div className="mapping-role-row" key={role}>
                <div className="role-name">
                  <span className={cx('role-icon', `role-${role}`)}>
                    {role === 'date' ? '日' : role === 'sample' ? '样' : '读'}
                  </span>
                  {ROLE_LABEL[role]}
                </div>
                <div className="mapping-select-wrap">
                  <Select
                    aria-label={`${ROLE_LABEL[role]}列对应`}
                    value={idx === null ? '' : String(idx)}
                    className={outOfRange ? 'select-error' : ''}
                    onChange={(e) => setMappingRole(id, role, e.target.value === '' ? null : Number(e.target.value))}
                  >
                    <option value="">— 不对应 —</option>
                    {options.map((o) => (
                      <option key={o.index} value={o.index}>
                        第 {o.index + 1} 列 · 列名「{o.name === '' ? '空' : o.name}」
                        {o.duplicateOrdinal !== null ? `（同名第 ${o.duplicateOrdinal} 个）` : ''}
                        {o.example ? ` · 示例：${o.example.replace(/\s+/g, ' ').slice(0, 18)}` : ''}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="role-status">
                  {idx === null && <Badge tone="neutral">未选择</Badge>}
                  {outOfRange && <Badge tone="red">列位不存在</Badge>}
                  {!outOfRange && option && (
                    <>
                      <Badge tone="green">第 {idx! + 1} 列</Badge>
                      <span className="hint-text">「{option.name || '空列名'}」</span>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="notice notice-warn" style={{ marginTop: 14 }}>
          <span className="notice-icon">⚠</span>
          <div>
            样稿甲的表头有两个同名「读数」列：下拉会显示成「第 3 列 · 列名『读数』（同名第 1 个）」和「第 4 列 ·
            列名『读数』（同名第 2 个）」。请按你要采用的实际列位选择；切换分隔符导致列数变化时，失效对应会立刻标红。
          </div>
        </div>
      </Card>

      <Card title={`本稿列位一览（${header.length} 列）`}>
        <div className="mini-table-wrap column-map">
          <table className="grid-table">
            <thead>
              <tr>
                <th style={{ width: 90 }}>列位</th>
                <th>原列名</th>
                <th>首条数据示例</th>
                <th style={{ width: 180 }}>当前对应到</th>
              </tr>
            </thead>
            <tbody>
              {options.map((o) => {
                const roles = mappedRolesByIndex.get(o.index) ?? [];
                return (
                  <tr key={o.index}>
                    <td className="mono"><strong>第 {o.index + 1} 列</strong></td>
                    <td>
                      <span className="mono">{o.name === '' ? <span className="cell-empty-mark">（空列名）</span> : `「${o.name}」`}</span>
                      {o.duplicateOrdinal !== null && <Badge tone="purple" style={{ marginLeft: 8 }}>重复列名 · 第 {o.duplicateOrdinal} 个</Badge>}
                    </td>
                    <td className="mono" style={{ maxWidth: 320 }}>
                      {o.example === '' ? <span className="cell-empty-mark">空</span> : (
                        <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{o.example.replace(/\n/g, '↵\n')}</span>
                      )}
                    </td>
                    <td>
                      <span className="mapped-chip">
                        {roles.length === 0 ? <span className="hint-text">—</span> : roles.map((r) => (
                          <Badge key={r} tone={r === 'date' ? 'blue' : r === 'sample' ? 'teal' : 'amber'}>{ROLE_LABEL[r]}</Badge>
                        ))}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="hint-text" style={{ marginTop: 10 }}>
          列数和预期不一致？回到
          <Button variant="ghost" size="sm" onClick={() => goStep(0)}>第 1 步调整分隔符</Button>
          ，原稿不会被修改。
        </p>
      </Card>
    </div>
  );
}

function IconColumns() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="3" y="4" width="18" height="16" rx="2" stroke="currentColor" strokeWidth="1.6" />
      <path d="M9 4v16M15 4v16M3 9h18M3 14h18" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

function IconSwitch() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M4 8h13l-3-3M20 16H7l3 3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
