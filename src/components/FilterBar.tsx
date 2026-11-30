import type { FacetOption, Facets, Filters } from '../types'

interface FacetGroupProps {
  title: string
  options: FacetOption[]
  selectedValues: string[]
  onToggle: (value: string) => void
}

function deltaText(delta: number, selected: boolean): { text: string; cls: string } | null {
  if (delta === 0) return { text: '±0', cls: 'delta delta-zero' }
  if (selected) {
    // 已选中：显示取消后会多出的数量
    return { text: `取消后 +${delta}`, cls: 'delta delta-plus' }
  }
  if (delta < 0) return { text: `${delta}`, cls: 'delta delta-minus' }
  return { text: `+${delta}`, cls: 'delta delta-plus' }
}

export function FacetGroup({ title, options, selectedValues, onToggle }: FacetGroupProps) {
  return (
    <fieldset className="facet-group">
      <legend>{title}</legend>
      <div className="facet-chips">
        {options.map((opt) => {
          const selected = selectedValues.includes(opt.value)
          const d = deltaText(opt.delta, selected)
          return (
            <button
              type="button"
              key={opt.value}
              className={selected ? 'chip chip-on' : 'chip'}
              aria-pressed={selected}
              onClick={() => onToggle(opt.value)}
              title={
                selected
                  ? `当前已选；点一下取消，结果数变化：${opt.delta > 0 ? `+${opt.delta}` : opt.delta}`
                  : `点一下加入筛选，结果数变化：${opt.delta}`
              }
            >
              <span className="chip-label">
                {opt.label}
                {opt.subLabel && <span className="chip-sublabel">{opt.subLabel}</span>}
              </span>
              <span className="chip-meta">
                <span className="chip-count">{opt.count}</span>
                {d && <span className={d.cls}>{d.text}</span>}
              </span>
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}

interface FilterBarProps {
  filters: Filters
  facets: Facets
  total: number
  onTextChange: (text: string) => void
  onToggleEra: (era: string) => void
  onToggleSite: (siteId: string) => void
  onReset: () => void
  onExample: (f: Filters) => void
}

const EXAMPLES: Array<{ key: string; label: string; filters: Filters }> = [
  {
    key: 'missing',
    label: '缺字命中：凤□三年',
    filters: { text: '凤□三年', eras: [], sites: [] },
  },
  {
    key: 'alt',
    label: '异读命中：道生',
    filters: { text: '道生', eras: [], sites: [] },
  },
  {
    key: 'samesite',
    label: '同名地点：龙门镇两处',
    filters: { text: '', eras: [], sites: ['site-longmen-hd', 'site-longmen-jn'] },
  },
]

export function FilterBar({
  filters,
  facets,
  total,
  onTextChange,
  onToggleEra,
  onToggleSite,
  onReset,
  onExample,
}: FilterBarProps) {
  return (
    <section className="filter-bar" aria-label="查找条件">
      <div className="filter-row">
        <label className="text-filter" htmlFor="inscription-input">
          <span className="filter-title">题字关键词</span>
          <input
            id="inscription-input"
            type="text"
            value={filters.text}
            placeholder="可直接贴半句题字；□ 代表一个缺字，空格分隔多个词（且）"
            onChange={(e) => onTextChange(e.target.value)}
          />
          <span className="filter-hint">例：凤□三年、造像 题记</span>
        </label>
      </div>

      <FacetGroup
        title={`年代（再选一项会多/少多少结果，当前共 ${total} 行）`}
        options={facets.eras}
        selectedValues={filters.eras}
        onToggle={onToggleEra}
      />
      <FacetGroup
        title="出土地（同名地点靠所属道/州区分）"
        options={facets.sites}
        selectedValues={filters.sites}
        onToggle={onToggleSite}
      />

      <div className="filter-actions">
        <span className="examples-label">内置示例：</span>
        {EXAMPLES.map((ex) => (
          <button key={ex.key} type="button" className="link-btn" onClick={() => onExample(ex.filters)}>
            {ex.label}
          </button>
        ))}
        <button type="button" className="link-btn link-btn-danger" onClick={onReset}>
          清空全部条件
        </button>
      </div>
    </section>
  )
}
