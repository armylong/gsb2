import { Sentence, Token, tokenize } from './tokenize';

export interface Op {
  type: 'eq' | 'del' | 'ins';
  ai: number | null; // 甲侧(过滤后)词元下标
  bi: number | null; // 乙侧(过滤后)词元下标
}

export interface SentencePair {
  a: number | null; // 甲稿句子下标
  b: number | null; // 乙稿句子下标
  kind: 'equal' | 'modified' | 'deleted' | 'inserted';
}

export interface Hunk {
  id: string;
  kind: 'replace' | 'delete-sentence' | 'insert-sentence' | 'merged';
  aSent: number | null;
  bSent: number | null;
  aPos: number | null; // 甲侧起始词位(1 起, 按当前规则计)
  bPos: number | null;
  aTokens: Token[];
  bTokens: Token[];
  aRaw: string; // 甲侧原文片段
  bRaw: string;
  accepted?: boolean;
  decisionId?: string;
  children?: Hunk[];
}

export interface PairView {
  pair: SentencePair;
  pairKey: string;
  ops: Op[] | null;
  altAvailable: boolean; // 相同词离得近、存在多种对法
  fa: Token[]; // 甲侧参与比较的词元(ops 下标对应这里)
  fb: Token[];
  hunks: Hunk[];
}

export interface CompareResult {
  sentsA: Sentence[];
  sentsB: Sentence[];
  pairs: PairView[];
  hunks: Hunk[]; // 按顺序的全部差异块
}

function lcsLen(a: string[], b: string[]): number {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  return dp[0][0];
}

// 两句的相似度: 共有词占比, 用于缺口内配对(不像的句子宁可一删一增也不硬配)
function sentSim(a: Sentence, b: Sentence): number {
  const x = a.tokens.map((t) => t.norm).filter((s) => s !== '');
  const y = b.tokens.map((t) => t.norm).filter((s) => s !== '');
  if (x.length === 0 || y.length === 0) return 0;
  return (2 * lcsLen(x, y)) / (x.length + y.length);
}

const PAIR_MIN_SIM = 0.2;

// 句子级 LCS 对齐: 漏抄/多抄整句后, 后面的句子接回同一位置
export function alignSentences(A: Sentence[], B: Sentence[]): SentencePair[] {
  const n = A.length;
  const m = B.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        A[i].norm !== '' && A[i].norm === B[j].norm
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const pairs: SentencePair[] = [];
  // 缺口内按相似度配对: 够像的配成"改了的句子", 不像的一删一增
  const flush = (ai: number, bj: number, ti: number, tj: number) => {
    const la = ti - ai;
    const lb = tj - bj;
    if (la === 0 && lb === 0) return;
    const sim: number[][] = Array.from({ length: la }, (_, i) =>
      Array.from({ length: lb }, (_, j) => sentSim(A[ai + i], B[bj + j])),
    );
    const g: number[][] = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0));
    for (let i = la - 1; i >= 0; i--)
      for (let j = lb - 1; j >= 0; j--) {
        const pair = sim[i][j] >= PAIR_MIN_SIM ? g[i + 1][j + 1] + sim[i][j] : -1e9;
        g[i][j] = Math.max(pair, g[i + 1][j], g[i][j + 1]);
      }
    let i = 0;
    let j = 0;
    while (i < la && j < lb) {
      const pair = sim[i][j] >= PAIR_MIN_SIM ? g[i + 1][j + 1] + sim[i][j] : -1e9;
      if (g[i][j] === pair) {
        pairs.push({ a: ai + i, b: bj + j, kind: 'modified' });
        i++;
        j++;
      } else if (g[i][j] === g[i + 1][j]) {
        pairs.push({ a: ai + i, b: null, kind: 'deleted' });
        i++;
      } else {
        pairs.push({ a: null, b: bj + j, kind: 'inserted' });
        j++;
      }
    }
    while (i < la) pairs.push({ a: ai + i++, b: null, kind: 'deleted' });
    while (j < lb) pairs.push({ a: null, b: bj + j++, kind: 'inserted' });
  };
  let i = 0;
  let j = 0;
  let ai = 0;
  let bj = 0;
  while (i < n && j < m) {
    if (A[i].norm !== '' && A[i].norm === B[j].norm) {
      flush(ai, bj, i, j);
      pairs.push({ a: i, b: j, kind: 'equal' });
      i++;
      j++;
      ai = i;
      bj = j;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  flush(ai, bj, n, m);
  return pairs;
}

// 词级 diff; tie 决定并列时优先删(靠前对齐)还是优先增(靠后对齐)
export function diffTokens(a: string[], b: string[], tie: 'del' | 'ins'): Op[] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'eq', ai: i, bi: j });
      i++;
      j++;
    } else if (dp[i + 1][j] > dp[i][j + 1]) {
      ops.push({ type: 'del', ai: i, bi: null });
      i++;
    } else if (dp[i][j + 1] > dp[i + 1][j]) {
      ops.push({ type: 'ins', ai: null, bi: j });
      j++;
    } else if (tie === 'del') {
      ops.push({ type: 'del', ai: i, bi: null });
      i++;
    } else {
      ops.push({ type: 'ins', ai: null, bi: j });
      j++;
    }
  }
  while (i < n) ops.push({ type: 'del', ai: i++, bi: null });
  while (j < m) ops.push({ type: 'ins', ai: null, bi: j++ });
  return ops;
}

const local = (s: Sentence, t0: Token, t1: Token) =>
  s.text.slice(t0.start - s.start, t1.end - s.start);

function hunksFromOps(
  ops: Op[],
  sa: Sentence,
  sb: Sentence,
  fa: Token[],
  fb: Token[],
  pi: number,
): Hunk[] {
  const hunks: Hunk[] = [];
  let i = 0;
  let k = 0;
  while (i < ops.length) {
    if (ops[i].type === 'eq') {
      i++;
      continue;
    }
    const aIdx: number[] = [];
    const bIdx: number[] = [];
    let j = i;
    while (j < ops.length && ops[j].type !== 'eq') {
      if (ops[j].ai != null) aIdx.push(ops[j].ai!);
      if (ops[j].bi != null) bIdx.push(ops[j].bi!);
      j++;
    }
    const aToks = aIdx.map((x) => fa[x]);
    const bToks = bIdx.map((x) => fb[x]);
    hunks.push({
      id: `p${pi}h${k++}`,
      kind: 'replace',
      aSent: sa.index,
      bSent: sb.index,
      aPos: aIdx.length ? aIdx[0] + 1 : null,
      bPos: bIdx.length ? bIdx[0] + 1 : null,
      aTokens: aToks,
      bTokens: bToks,
      aRaw: aToks.length ? local(sa, aToks[0], aToks[aToks.length - 1]) : '',
      bRaw: bToks.length ? local(sb, bToks[0], bToks[bToks.length - 1]) : '',
    });
    i = j;
  }
  return hunks;
}

export function compareTexts(
  textA: string,
  textB: string,
  ignore: boolean,
  ties: Record<string, 'del' | 'ins'>,
): CompareResult {
  const sentsA = tokenize(textA, ignore);
  const sentsB = tokenize(textB, ignore);
  const spairs = alignSentences(sentsA, sentsB);
  const pairs: PairView[] = [];
  const hunks: Hunk[] = [];
  spairs.forEach((p, pi) => {
    const key = `${p.a ?? 'x'}:${p.b ?? 'x'}`;
    if (p.kind === 'equal' || p.kind === 'modified') {
      const sa = sentsA[p.a!];
      const sb = sentsB[p.b!];
      const fa = sa.tokens.filter((t) => t.norm !== '');
      const fb = sb.tokens.filter((t) => t.norm !== '');
      const opsDel = diffTokens(fa.map((t) => t.norm), fb.map((t) => t.norm), 'del');
      const opsIns = diffTokens(fa.map((t) => t.norm), fb.map((t) => t.norm), 'ins');
      const alt = JSON.stringify(opsDel) !== JSON.stringify(opsIns);
      const ops = (ties[key] ?? 'del') === 'del' ? opsDel : opsIns;
      const hs = p.kind === 'modified' ? hunksFromOps(ops, sa, sb, fa, fb, pi) : [];
      pairs.push({ pair: p, pairKey: key, ops, altAvailable: alt, fa, fb, hunks: hs });
      hunks.push(...hs);
    } else {
      const h: Hunk =
        p.kind === 'deleted'
          ? {
              id: `p${pi}s`,
              kind: 'delete-sentence',
              aSent: p.a,
              bSent: null,
              aPos: 1,
              bPos: null,
              aTokens: sentsA[p.a!].tokens.filter((t) => t.norm !== ''),
              bTokens: [],
              aRaw: sentsA[p.a!].text,
              bRaw: '',
            }
          : {
              id: `p${pi}s`,
              kind: 'insert-sentence',
              aSent: null,
              bSent: p.b,
              aPos: null,
              bPos: 1,
              aTokens: [],
              bTokens: sentsB[p.b!].tokens.filter((t) => t.norm !== ''),
              aRaw: '',
              bRaw: sentsB[p.b!].text,
            };
      pairs.push({ pair: p, pairKey: key, ops: null, altAvailable: false, fa: [], fb: [], hunks: [h] });
      hunks.push(h);
    }
  });
  return { sentsA, sentsB, pairs, hunks };
}
