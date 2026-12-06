import type {
  ComponentType,
  ExportPayload,
  ImportResult,
  KeyEvent,
  MatrixConfig,
} from './types.ts';
import { isValidKey, keyId } from './types.ts';

/** 导出当前接线与事件序列为可保存的 JSON 字符串 */
export function exportConfig(config: MatrixConfig, events: KeyEvent[]): string {
  const payload: ExportPayload = {
    app: 'keyboard-matrix-sim',
    version: 1,
    dims: config.dims,
    labels: config.labels,
    globalComponent: config.components.global,
    overrides: config.components.overrides,
    events: events.map((e) => ({ keyId: e.keyId, type: e.type })),
  };
  return JSON.stringify(payload, null, 2);
}

const VALID_COMPONENTS: ComponentType[] = ['none', 'diode-r2c', 'diode-c2r'];

/**
 * 导入并严格校验。任何键位不存在都会明确报错；
 * 出错时返回 ok=false 与错误信息，调用方保留原有示例不动。
 */
export function importConfig(text: string): ImportResult {
  const errors: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`JSON 解析失败：${(e as Error).message}`] };
  }

  const obj = raw as Partial<ExportPayload> | null;
  if (!obj || typeof obj !== 'object') {
    return { ok: false, errors: ['文件内容不是有效的对象'] };
  }
  if (obj.app !== 'keyboard-matrix-sim') {
    errors.push(`缺少或不匹配的 app 标识（期望 "keyboard-matrix-sim"，实际为 ${JSON.stringify(obj.app)}）`);
  }

  const rows = Number(obj.dims?.rows);
  const cols = Number(obj.dims?.cols);
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 2 || cols < 2 || rows > 8 || cols > 8) {
    errors.push(`矩阵尺寸无效：dims=${JSON.stringify(obj.dims)}（行列均需为 2~8 的整数）`);
    return { ok: false, errors };
  }
  const dims = { rows, cols };
  const total = rows * cols;

  let labels: string[] = [];
  if (!Array.isArray(obj.labels) || obj.labels.length !== total) {
    errors.push(`labels 长度应为 ${total}，实际为 ${Array.isArray(obj.labels) ? obj.labels.length : '非数组'}；已改用默认键帽`);
    labels = defaultLabels(rows, cols);
  } else {
    labels = obj.labels.map((x) => String(x));
  }

  if (!VALID_COMPONENTS.includes(obj.globalComponent as ComponentType)) {
    errors.push(`全局元件类型无效：${JSON.stringify(obj.globalComponent)}，已按"无元件（裸开关）"处理`);
  }
  const global: ComponentType = VALID_COMPONENTS.includes(obj.globalComponent as ComponentType)
    ? (obj.globalComponent as ComponentType)
    : 'none';

  const overrides: Record<string, ComponentType> = {};
  const overrideObj = obj.overrides ?? {};
  if (typeof overrideObj !== 'object' || Array.isArray(overrideObj)) {
    errors.push('overrides 必须是键值对象，已忽略全部单键设置');
  } else {
    for (const [id, comp] of Object.entries(overrideObj)) {
      if (!isValidKey(id, dims)) {
        errors.push(`单键元件设置里存在不存在的键位：${id}（矩阵只有 ${rows} 行 × ${cols} 列），已跳过`);
        continue;
      }
      if (!VALID_COMPONENTS.includes(comp as ComponentType)) {
        errors.push(`键位 ${id} 的元件类型无效：${JSON.stringify(comp)}，已跳过`);
        continue;
      }
      overrides[id] = comp as ComponentType;
    }
  }

  const events: KeyEvent[] = [];
  if (!Array.isArray(obj.events)) {
    errors.push('events 必须是数组，已按空序列处理');
  } else {
    obj.events.forEach((e, i) => {
      const ev = e as { keyId?: unknown; type?: unknown };
      const id = String(ev?.keyId ?? '');
      const type = ev?.type;
      if (!isValidKey(id, dims)) {
        errors.push(`事件 #${i + 1} 引用了不存在的键位：${JSON.stringify(ev?.keyId)}，已跳过`);
        return;
      }
      if (type !== 'down' && type !== 'up') {
        errors.push(`事件 #${i + 1}（键位 ${id}）类型无效：${JSON.stringify(type)}，已跳过`);
        return;
      }
      events.push({ seq: events.length, keyId: id, type });
    });
  }

  const config: MatrixConfig = {
    dims,
    labels,
    components: { global, overrides },
  };
  return { ok: errors.length === 0, errors, config, events };
}

export function defaultLabels(rows: number, cols: number): string[] {
  const out: string[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      out.push(keyId(r, c));
    }
  }
  void cols;
  return out;
}
