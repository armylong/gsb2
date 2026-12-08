// 样例数据的唯一来源：构建期直接内联 samples/ 下的文件，页面点击「载入样例」时同步可用。
// 覆盖率脚本读的是同一组文件，因此页面行为与脚本数据不会漂移。
import quickRecord from '../../samples/quick-record.json';
import importCsv from '../../samples/import.csv?raw';
import reviewRecords from '../../samples/review-records.json';

// BUOY: samples
export function getQuickSample(kind) {
  return quickRecord.samples.find((s) => s.type === kind) ?? null;
}

// BUOY: samples-import
export function getImportCsv() {
  return importCsv;
}

// BUOY: samples-review
export function getReviewRecords() {
  return reviewRecords.records;
}
