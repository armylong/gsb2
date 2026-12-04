// 内置核算：用几组容易手算的数据验证对称性、偏重分配与线长不足。
// 同一套检查既在网页「核算验证」面板里运行，也被 scripts/verify.ts 在命令行运行。
import { analyze, findBalanceAngle } from './solve';
import { parseCaseText, serializeCase } from './caseFile';
import {
  presetCrossed,
  presetDoubleSym,
  presetOffsetHeavy,
  presetShortWire,
  presetSingleSym,
} from './presets';
import type { CaseState } from './types';

export interface CheckResult {
  id: string;
  name: string;
  pass: boolean;
  detail: string;
}

const approx = (a: number | null, b: number, tol = 1e-6): boolean =>
  a !== null && Number.isFinite(a) && Math.abs(a - b) <= tol;

function check(id: string, name: string, pass: boolean, detail: string): CheckResult {
  return { id, name, pass, detail };
}

/** 偏重找平回归用的固定平衡角（求解器扫描 + 二分得到，公差 0.1°）。 */
export const OFFSET_TILT_ROOT_DEG = 5.51;

export function runSelfCheck(): CheckResult[] {
  const results: CheckResult[] = [];

  // 1) 单点 · 左右对称：T = 5√2，P 总竖向负担 = W = 10
  {
    const a = analyze(presetSingleSym.build());
    const tExpect = 5 * Math.SQRT2;
    const tOk = approx(a.tensions.L, tExpect, 1e-6) && approx(a.tensions.R, tExpect, 1e-6);
    const burdenOk =
      a.pivots.length === 1 &&
      approx(a.pivots[0].vertical, 10, 1e-6) &&
      approx(a.legs.L.verticalBurden, 5, 1e-6) &&
      approx(a.legs.R.verticalBurden, 5, 1e-6);
    const ok =
      a.verdict === 'balanced' && tOk && burdenOk &&
      Math.abs(a.torque) < 1e-6 && !a.crossed && a.comInRange;
    results.push(
      check(
        'single-sym',
        '单点对称：T_L=T_R=5√2≈7.071，P 竖向负担 10',
        ok,
        `判定=${a.verdict}；T_L=${a.tensions.L?.toFixed(4)} T_R=${a.tensions.R?.toFixed(4)}；P 竖向=${a.pivots[0]?.vertical.toFixed(4)}；M_G=${a.torque.toExponential(2)}`,
      ),
    );
  }

  // 2) 两点 · 左右对称（3-4-5）：T=6.25，每支点竖向 5、水平 ±3.75
  {
    const a = analyze(presetDoubleSym.build());
    const pL = a.pivots.find((p) => p.key === 'left');
    const pR = a.pivots.find((p) => p.key === 'right');
    const ok =
      a.verdict === 'balanced' &&
      approx(a.tensions.L, 6.25) &&
      approx(a.tensions.R, 6.25) &&
      approx(pL?.vertical ?? null, 5) &&
      approx(pR?.vertical ?? null, 5) &&
      approx(pL?.horizontal ?? null, 3.75) &&
      approx(pR?.horizontal ?? null, -3.75) &&
      Math.abs(a.torque) < 1e-6;
    results.push(
      check(
        'double-sym',
        '两点对称：T=6.25，P₁/P₂ 竖向各 5、水平 ±3.75',
        ok,
        `判定=${a.verdict}；T=${a.tensions.L?.toFixed(3)}/${a.tensions.R?.toFixed(3)}；P₁=(V ${pL?.vertical.toFixed(2)}, H ${pL?.horizontal.toFixed(2)})；P₂=(V ${pR?.vertical.toFixed(2)}, H ${pR?.horizontal.toFixed(2)})`,
      ),
    );
  }

  // 3) 两点 · 重心偏重（竖直绳）：T_L=4、T_R=6，支点负担 4/6
  {
    const a = analyze(presetOffsetHeavy.build());
    const pL = a.pivots.find((p) => p.key === 'left');
    const pR = a.pivots.find((p) => p.key === 'right');
    const ok =
      a.verdict === 'balanced' &&
      approx(a.tensions.L, 4) &&
      approx(a.tensions.R, 6) &&
      approx(pL?.vertical ?? null, 4) &&
      approx(pR?.vertical ?? null, 6) &&
      Math.abs(a.torque) < 1e-6;
    results.push(
      check(
        'offset-heavy',
        '重心右偏 6u：竖直绳 T_L=4、T_R=6，负担 4/6',
        ok,
        `判定=${a.verdict}；G=(${a.com.x.toFixed(1)},${a.com.y.toFixed(1)})；T_L=${a.tensions.L} T_R=${a.tensions.R}；P₁竖向=${pL?.vertical} P₂竖向=${pR?.vertical}`,
      ),
    );
  }

  // 4) 线长不足：右段 ℓ=18 < d=30，缺口 12，右段不绷上
  {
    const a = analyze(presetShortWire.build());
    const ok =
      a.verdict === 'unbalanced' &&
      a.legs.L.engaged === true &&
      a.legs.R.engaged === false &&
      approx(a.legs.R.gap, 12) &&
      // 右线头从 B=(110,53) 沿方向 (0.6,-0.8) 量 18：(120.8, 38.6)
      approx(a.legs.R.stubEnd.x, 120.8, 1e-6) &&
      approx(a.legs.R.stubEnd.y, 38.6, 1e-6) &&
      a.reasons.some((r) => r.includes('右段'));
    results.push(
      check(
        'short-wire',
        '线长不足：左段绷上（ℓ=d=30），右段缺 12u 未绷',
        ok,
        `左 reach=${a.legs.L.reach} d=${a.legs.L.span.toFixed(1)} ℓ=${a.legs.L.length}；右 reach=${a.legs.R.reach} d=${a.legs.R.span.toFixed(1)} ℓ=${a.legs.R.length} 缺口=${a.legs.R.gap.toFixed(1)}`,
      ),
    );
  }

  // 5) 挂线交叉：crossed 且读数失效
  {
    const a = analyze(presetCrossed.build());
    const ok =
      a.verdict === 'invalid' &&
      a.readingsValid === false &&
      a.crossed === true &&
      a.crossPoint !== null &&
      // 两弦参数交点：t=5/13 -> (80, 569/13≈43.769)
      approx(a.crossPoint?.x ?? null, 80, 1e-6) &&
      approx(a.crossPoint?.y ?? null, 569 / 13, 1e-3);
    results.push(
      check(
        'crossed-invalid',
        '左右挂线交叉于 (80, 43.8)：平衡读数作废',
        ok,
        `判定=${a.verdict}；crossed=${a.crossed}；交点=(${a.crossPoint?.x.toFixed(1)},${a.crossPoint?.y.toFixed(1)})；原因数=${a.reasons.length}`,
      ),
    );
  }

  // 6) 偏重后自动找平：对称两点几何 + 重心右偏 10，线长留余量（40/40），
  //    找平角为小正角 ≈ +5.51°（右重侧下沉），根处力矩≈0 且张力为正。
  {
    const s: CaseState = presetDoubleSym.build();
    s.frame.comOffset = { x: 10, y: 0 };
    s.frame.angleDeg = 0;
    s.wire = { total: 80, leftLen: 40 };
    const root = findBalanceAngle(s);
    const atRoot: CaseState = { ...s, frame: { ...s.frame, angleDeg: root ?? 0 } };
    const a = analyze(atRoot);
    const ok =
      root !== null &&
      Math.abs(root - OFFSET_TILT_ROOT_DEG) < 0.1 &&
      a.verdict === 'balanced' &&
      Math.abs(a.torque) < 1e-4 &&
      (a.tensions.L ?? 0) > 0 &&
      (a.tensions.R ?? 0) > 0;
    results.push(
      check(
        'relevel-offset',
        `偏重 10u 后重新找平：平衡角≈+${OFFSET_TILT_ROOT_DEG}°（右重侧下沉）`,
        ok,
        `扫描根 θ*=${root?.toFixed(3)}°（回归常量 ${OFFSET_TILT_ROOT_DEG}°）；根处判定=${a.verdict} M_G=${a.torque.toExponential(2)} T=${a.tensions.L?.toFixed(2)}/${a.tensions.R?.toFixed(2)}`,
      ),
    );
  }

  // 7) 文件存取往返：保存 -> 解析 -> 关键字段一致
  {
    const s = presetOffsetHeavy.build();
    const text = serializeCase(s);
    const parsed = parseCaseText(text);
    let ok = false;
    let detail = '';
    if (parsed.ok) {
      const p = parsed.state;
      ok =
        p.mode === 'double' &&
        p.frame.width === 80 &&
        p.frame.height === 50 &&
        p.frame.center.x === 80 &&
        p.frame.comOffset.x === 6 &&
        p.supports.left.x === 50 &&
        p.supports.right.y === 29 &&
        approx(p.wire.total, 48) &&
        approx(p.wire.leftLen, 24);
      detail = `往返模式=${p.mode}；框=${p.frame.width}×${p.frame.height}；重心偏移=(${p.frame.comOffset.x},${p.frame.comOffset.y})；线=${p.wire.total}/${p.wire.leftLen}`;
    } else {
      detail = `解析失败：${parsed.error}`;
    }
    results.push(check('file-roundtrip', '案例文件保存 / 打开往返一致', ok, detail));
  }

  // 8) 坏文件被拒绝
  {
    const bad = parseCaseText('{"format":"hangframe-case","version":1,"mode":"nope"}');
    results.push(
      check('bad-file', '损坏 / 字段缺失的文件被明确拒绝', !bad.ok, bad.ok ? '错误地接受了坏文件' : `拒绝原因：${bad.error}`),
    );
  }

  return results;
}

export function allPassed(results: CheckResult[]): boolean {
  return results.every((r) => r.pass);
}
