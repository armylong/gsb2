/** 按字符做 LCS 差异比较（中文无空格，逐字比即可） */

export type DiffOp =
  | { type: 'same'; value: string }
  | { type: 'add'; value: string }
  | { type: 'del'; value: string };

export function diffChars(before: string, after: string): DiffOp[] {
  const a = Array.from(before);
  const b = Array.from(after);
  const m = a.length;
  const n = b.length;

  // dp[i][j] = a[i..] 与 b[j..] 的 LCS 长度
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  const push = (op: DiffOp) => {
    const last = ops[ops.length - 1];
    if (last && last.type === op.type) {
      last.value += op.value;
    } else {
      ops.push({ ...op });
    }
  };

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      push({ type: 'same', value: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push({ type: 'del', value: a[i] });
      i++;
    } else {
      push({ type: 'add', value: b[j] });
      j++;
    }
  }
  while (i < m) push({ type: 'del', value: a[i++] });
  while (j < n) push({ type: 'add', value: b[j++] });
  return ops;
}

/** 工具：判断两段文本是否实际不同（空串与缺失等价） */
export function textChanged(a: string | null | undefined, b: string): boolean {
  return (a ?? '') !== b;
}
