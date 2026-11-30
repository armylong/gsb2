// 稳定序列化与内容哈希:合并判断全部基于内容哈希,而不是文件名

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`;
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** 卡片内容哈希(不含 id 之外的任何身份字段,步骤文字/引用变化都会变) */
export async function hashCard(card: unknown): Promise<string> {
  return sha256Hex(stableStringify(card));
}

/** 附件内容哈希(直接对内联内容计算,同名文件内容不同则哈希不同) */
export async function hashFileContent(content: string): Promise<string> {
  return sha256Hex(content);
}

export function shortHash(hash: string): string {
  return hash.slice(0, 8);
}
