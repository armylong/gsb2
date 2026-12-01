let counter = 0;

/** 生成段 / 拍板用的唯一 id（可预测前缀，测试里不依赖具体值） */
export function uid(prefix: string): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter}`;
}
