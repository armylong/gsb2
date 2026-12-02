import { useEffect, useMemo, useRef, useState } from 'react';
import { INK_COLORS, PAPERS, SPECS, type CorrectionInput, type SheetState, type SheetTemplate } from '../types';
import { analyze, formatQty, overrideSource } from '../model';
import { validateCorrectionInput } from '../store';

interface CorrectionDialogProps {
  open: boolean;
  sheet: SheetState;
  template: SheetTemplate;
  batchId: string;
  onClose: () => void;
  onSubmit: (input: CorrectionInput) => void;
}

interface FormState {
  source: string;
  qtyDelta: string;
  paper: string;
  spec: string;
  color: string;
  remark: string;
}

const EMPTY: FormState = {
  source: '',
  qtyDelta: '',
  paper: '',
  spec: '',
  color: '',
  remark: '',
};

export function CorrectionDialog({
  open,
  sheet,
  template,
  batchId,
  onClose,
  onSubmit,
}: CorrectionDialogProps) {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const sourceRef = useRef<HTMLInputElement | null>(null);
  const analysis = useMemo(() => analyze(sheet, template), [sheet, template]);

  useEffect(() => {
    if (!open) return;
    setForm(EMPTY);
    setError(null);
    const id = window.setTimeout(() => sourceRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open, batchId]);

  if (!open) return null;
  const summary = analysis.summaryByBatch.get(batchId);
  const batch = template.batches.find((item) => item.id === batchId);
  if (!summary || !batch) return null;

  const deltaNumber = form.qtyDelta.trim() === '' ? 0 : Number(form.qtyDelta);
  const deltaValid = Number.isSafeInteger(deltaNumber);
  const previewNet = summary.netQty + (deltaValid ? deltaNumber : 0);

  const patch = (key: keyof FormState, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setError(null);
  };

  const submit = () => {
    const input: CorrectionInput = {
      batchId,
      source: form.source,
      qtyDelta: deltaValid ? deltaNumber : Number.NaN,
      overrides: {
        paper: form.paper || undefined,
        spec: form.spec || undefined,
        color: form.color || undefined,
        remark: form.remark || undefined,
      },
    };
    const message = validateCorrectionInput(input, sheet.corrections);
    if (message) {
      setError(message);
      return;
    }
    onSubmit(input);
    onClose();
  };

  const fieldSource = (field: 'paper' | 'spec' | 'color' | 'remark') =>
    overrideSource(sheet.corrections, batchId, field);

  return (
    <div className="modal-layer" role="presentation" onMouseDown={onClose}>
      <section
        className="modal correction-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="correction-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <h2 id="correction-title">登记更正 · 批次 {summary.code}</h2>
            <p>
              {batch.customer} · 交期 {batch.due} · 本批 {summary.rowCount} 行。更正覆盖本批全部行，
              合计 = 原数量 + 差额。
            </p>
          </div>
          <button type="button" className="ghost" onClick={onClose} aria-label="关闭更正面板">
            ✕
          </button>
        </header>

        <div className="correction-body">
          <div className="form-grid">
            <label>
              <span>更正来源 *</span>
              <input
                ref={sourceRef}
                value={form.source}
                onChange={(event) => patch('source', event.target.value)}
                placeholder="例：主任口头通知 / 工单 KH-118"
                aria-invalid={error?.includes('来源') || undefined}
              />
            </label>
            <label>
              <span>数量差额 *</span>
              <input
                inputMode="numeric"
                value={form.qtyDelta}
                onChange={(event) => patch('qtyDelta', event.target.value)}
                placeholder="可正可负，例：-1200"
                aria-invalid={form.qtyDelta !== '' && !deltaValid}
              />
              <small>留空视为 0。差额作用于整批合计，不逐行改。</small>
            </label>
            <label>
              <span>覆盖纸张</span>
              <input
                list="corr-paper"
                value={form.paper}
                onChange={(event) => patch('paper', event.target.value)}
                placeholder="留空 = 不改"
              />
              <datalist id="corr-paper">
                {PAPERS.map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
              {fieldSource('paper') && (
                <small className="src-note">
                  现由「{fieldSource('paper')?.source}」覆盖为 {fieldSource('paper')?.value}
                </small>
              )}
            </label>
            <label>
              <span>覆盖规格</span>
              <input
                list="corr-spec"
                value={form.spec}
                onChange={(event) => patch('spec', event.target.value)}
                placeholder="留空 = 不改"
              />
              <datalist id="corr-spec">
                {SPECS.map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
              {fieldSource('spec') && (
                <small className="src-note">
                  现由「{fieldSource('spec')?.source}」覆盖为 {fieldSource('spec')?.value}
                </small>
              )}
            </label>
            <label>
              <span>覆盖色数</span>
              <input
                list="corr-color"
                value={form.color}
                onChange={(event) => patch('color', event.target.value)}
                placeholder="留空 = 不改"
              />
              <datalist id="corr-color">
                {INK_COLORS.map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
              {fieldSource('color') && (
                <small className="src-note">
                  现由「{fieldSource('color')?.source}」覆盖为 {fieldSource('color')?.value}
                </small>
              )}
            </label>
            <label>
              <span>覆盖备注</span>
              <input
                value={form.remark}
                onChange={(event) => patch('remark', event.target.value)}
                placeholder="留空 = 不改"
              />
              {fieldSource('remark') && (
                <small className="src-note">
                  现由「{fieldSource('remark')?.source}」覆盖为 {fieldSource('remark')?.value}
                </small>
              )}
            </label>
          </div>

          <aside className="correction-preview">
            <h3>合计预览</h3>
            <dl>
              <div>
                <dt>原数量</dt>
                <dd>{formatQty(summary.baseQty)}</dd>
              </div>
              <div>
                <dt>已登记差额</dt>
                <dd>{formatQty(summary.deltaQty)}</dd>
              </div>
              <div>
                <dt>本次差额</dt>
                <dd className={deltaNumber < 0 ? 'neg' : ''}>
                  {deltaValid ? formatQty(deltaNumber) : '—'}
                </dd>
              </div>
              <div className="total">
                <dt>更正后合计</dt>
                <dd className={previewNet < 0 ? 'neg' : ''}>{formatQty(previewNet)}</dd>
              </div>
            </dl>
            {previewNet < 0 && (
              <p className="neg-note">
                合计为负：来源「{form.source.trim() || '（未填来源）'}」，本次输入差额{' '}
                {deltaValid ? deltaNumber : '—'}。请确认单据或差额。
              </p>
            )}
            <div className="override-preview">
              <h4>覆盖范围</h4>
              {(['paper', 'spec', 'color', 'remark'] as const)
                .filter((field) => form[field].trim() !== '')
                .map((field) => (
                  <p key={field}>
                    {LABELS[field]}：本批 {summary.rowCount} 行全部改为「{form[field]}」
                  </p>
                ))}
              {(['paper', 'spec', 'color', 'remark'] as const).every(
                (field) => form[field].trim() === '',
              ) && <p className="muted">未选择字段覆盖，只调整数量差额。</p>}
            </div>
            {summary.corrections.length > 0 && (
              <div className="existing">
                <h4>本批已有更正</h4>
                <ul>
                  {summary.corrections.map((correction) => (
                    <li key={correction.id}>
                      {correction.source} · 差额 {correction.qtyDelta}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        </div>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <footer className="modal-foot">
          <p className="retain-note">更正会改变本批全部行的显示字段；登记后仍可撤销。</p>
          <div className="foot-actions">
            <button type="button" className="ghost" onClick={onClose}>
              取消
            </button>
            <button type="button" className="primary" onClick={submit}>
              登记更正
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}

const LABELS: Record<'paper' | 'spec' | 'color' | 'remark', string> = {
  paper: '纸张',
  spec: '规格',
  color: '色数',
  remark: '备注',
};
