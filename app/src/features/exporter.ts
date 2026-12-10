/**
 * 模板导出（异步按需 chunk：chunks/exporter.js）。
 *
 * 合规导出方式：在浏览器内生成 CSV（带 BOM，Excel 友好）→ Blob → 同源对象 URL →
 * 程序化 <a download> 触发下载。全程无内联脚本、无 eval、无外联、无 window.open/document.write。
 */

import { STATUS_LABELS, type VoucherRecord } from '../../../shared/vouchers';
import { dateStamp } from '../lib/dom';

function csvCell(value: string | null | undefined): string {
  const s = value ?? '';
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CSV_HEADERS = [
  '凭证号',
  '借阅人',
  '所属部门',
  '档案号',
  '档案名称',
  '档案门类',
  '借阅日期',
  '应还日期',
  '归还日期',
  '状态',
  '借阅用途',
  '库房管理员',
] as const;

/** 把当前查询/排序结果导出为 CSV 凭证模板并触发下载。 */
export function exportVoucherCsv(rows: readonly VoucherRecord[]): { fileName: string; bytes: number } {
  const lines = [CSV_HEADERS.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.voucherNo,
        r.borrower,
        r.department,
        r.archiveCode,
        r.archiveTitle,
        r.category,
        r.borrowDate,
        r.dueDate,
        r.returnDate ?? '',
        STATUS_LABELS[r.status],
        r.purpose,
        r.keeper,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  // BOM 保证 Excel 正确识别 UTF-8 中文。
  const csv = `﻿${lines.join('\r\n')}\r\n`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const fileName = `档案室借阅凭证模板_${dateStamp()}.csv`;

  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.dataset.testid = 'export-download-anchor';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 延迟释放对象 URL，确保下载已接管。
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);

  return { fileName, bytes: new Blob([csv]).size };
}
