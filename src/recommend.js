// 尺寸推荐纯函数引擎：说明页手动路径与姿势对齐路径共用同一套计算。
// 全部为确定性计算，不依赖 DOM，可直接被 Node 单测引用。

export const CATALOG = [
  { id: 'mf-half-5080', name: '镜尺 轻量半身 50×80cm', widthCm: 50, heightCm: 80, purpose: 'half' },
  { id: 'mf-half-60100', name: '镜尺 半身加长 60×100cm', widthCm: 60, heightCm: 100, purpose: 'half' },
  { id: 'mf-slim-60160', name: '镜尺 Slim 60×160cm', widthCm: 60, heightCm: 160, purpose: 'full' },
  { id: 'mf-std-70170', name: '镜尺 Standard 70×170cm', widthCm: 70, heightCm: 170, purpose: 'full' },
  { id: 'mf-comfort-80180', name: '镜尺 Comfort 80×180cm', widthCm: 80, heightCm: 180, purpose: 'full' },
  { id: 'mf-grand-90200', name: '镜尺 Grand 90×200cm', widthCm: 90, heightCm: 200, purpose: 'full' },
];

export const LIMITS = {
  heightCm: { min: 120, max: 220, default: 170 },
  distanceCm: { min: 40, max: 400, default: 160 },
};

export function clampNumber(value, min, max, fallback) {
  if (value === '' || value === null || value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function normalizeInput(input = {}) {
  const heightCm = clampNumber(
    input.heightCm,
    LIMITS.heightCm.min,
    LIMITS.heightCm.max,
    LIMITS.heightCm.default,
  );
  const distanceCm = clampNumber(
    input.distanceCm,
    LIMITS.distanceCm.min,
    LIMITS.distanceCm.max,
    LIMITS.distanceCm.default,
  );
  const purpose = input.purpose === 'half' ? 'half' : 'full';
  return { heightCm, distanceCm, purpose };
}

// 距离评估：距离说明页与推荐卡片共用的口径。
export function evaluateDistance(distanceCm, purpose = 'full') {
  if (purpose === 'half') {
    if (distanceCm < 60) {
      return {
        level: 'too-near',
        label: '距离偏近',
        tone: 'warn',
        advice: '半身照建议离镜 60–150cm；太近时面部与上身容易超出镜面范围，向后退半步即可。',
      };
    }
    if (distanceCm <= 180) {
      return {
        level: 'ideal',
        label: '距离合适',
        tone: 'good',
        advice: '这个距离看半身穿搭，面部细节和上衣版型都清楚。',
      };
    }
    return {
      level: 'far',
      label: '距离偏远',
      tone: 'info',
      advice: '距离超过 180cm 后半身画面占比变小，建议选稍大的半身镜或靠近一些。',
    };
  }
  if (distanceCm < 100) {
    return {
      level: 'too-near',
      label: '距离偏近',
      tone: 'warn',
      advice: '全身入镜建议至少 100cm。当前距离太近，镜面需要更高更宽才能收纳完整身形，建议后退到 120cm 以上。',
    };
  }
  if (distanceCm <= 260) {
    return {
      level: 'ideal',
      label: '距离舒适',
      tone: 'good',
      advice: '120–260cm 是全身试衣的舒适区间：全身能入镜，镜中细节也足够清楚。',
    };
  }
  if (distanceCm <= 340) {
    return {
      level: 'far',
      label: '距离偏远',
      tone: 'info',
      advice: '距离较远时镜中人物偏小，建议选高一些的镜子，并保证镜前光照均匀。',
    };
  }
  return {
    level: 'too-far',
    label: '距离过远',
    tone: 'warn',
    advice: '超过 340cm 后很难看清穿搭细节，建议把镜子挪近或选择更大尺寸的镜面。',
  };
}

function pickSku(purpose, needHeightCm, needWidthCm) {
  const candidates = CATALOG.filter((sku) => sku.purpose === purpose);
  const exact = candidates
    .filter((sku) => sku.heightCm >= needHeightCm && sku.widthCm >= needWidthCm)
    .sort((a, b) => a.heightCm - b.heightCm || a.widthCm - b.widthCm);
  if (exact.length > 0) return { sku: exact[0], upgraded: false };
  // 没有同时满足的现货尺寸时，取面积最大的一款作为兜底建议。
  const largest = [...candidates].sort(
    (a, b) => b.heightCm * b.widthCm - a.heightCm * a.widthCm,
  )[0];
  return { sku: largest, upgraded: true };
}

export function recommend(rawInput = {}) {
  const input = normalizeInput(rawInput);
  const { heightCm, distanceCm, purpose } = input;

  // 成人眼高约为身高的 0.93；平面镜像光学下限约为身高的一半。
  const eyeCm = Math.round(heightCm * 0.93);
  const theoryMinHeightCm = Math.round(heightCm / 2);
  // 肩宽按身高的 0.23 估算，两侧各留 14cm 余量。
  const shoulderCm = Math.round(heightCm * 0.23);
  const sideMarginCm = 14;
  const minWidthCm = Math.round(shoulderCm + sideMarginCm * 2);

  const distance = evaluateDistance(distanceCm, purpose);
  const reasons = [];

  let needHeightCm;
  let needWidthCm;

  if (purpose === 'half') {
    needHeightCm = Math.round(heightCm * 0.42) + 6;
    needWidthCm = Math.round(shoulderCm * 0.9) + 16;
    reasons.push(`半身场景按头到腰约 ${Math.round(heightCm * 0.42)}cm 估算，另留 6cm 穿搭余量。`);
  } else {
    // 理论镜高下限 H/2，实际选购还要给站姿偏移、鞋底、镜框与穿搭留余量。
    needHeightCm = theoryMinHeightCm + 52;
    needWidthCm = minWidthCm;
    reasons.push(
      `平面镜全身成像的理论最小镜高约为身高一半（${theoryMinHeightCm}cm），叠加 52cm 站姿与穿搭余量后，建议镜高不低于 ${needHeightCm}cm。`,
    );
    reasons.push(
      `按估算肩宽 ${shoulderCm}cm 加两侧各 ${sideMarginCm}cm 余量，建议镜宽不低于 ${needWidthCm}cm。`,
    );
  }

  if (distance.level === 'too-near') {
    needHeightCm += purpose === 'full' ? 18 : 8;
    needWidthCm += 10;
    reasons.push(`当前距离 ${distanceCm}cm 偏近，取景边缘容易裁切，尺寸需求上调一档余量。`);
  } else if (distance.level === 'far' || distance.level === 'too-far') {
    needHeightCm += 8;
    reasons.push(`当前距离 ${distanceCm}cm 偏远，略大的镜面能保证远处仍有足够的成像面积。`);
  } else {
    reasons.push(`站立距离 ${distanceCm}cm 落在推荐区间，按标准余量选镜即可。`);
  }

  const { sku, upgraded } = pickSku(purpose, needHeightCm, needWidthCm);
  if (upgraded) {
    reasons.push('现有系列中没有完全覆盖计算尺寸的款型，已直接推荐最大尺寸，实际可按墙面空间复核。');
  }

  // 光学反射区：镜面上需要覆盖的垂直区间约为 [眼高/2, (身高+眼高)/2]。
  const reflectionBottomCm = Math.round(eyeCm / 2);
  const extraHeight = Math.max(0, sku.heightCm - theoryMinHeightCm);
  const bottomMinCm = Math.max(0, reflectionBottomCm - Math.round(extraHeight * 0.6));
  const bottomMaxCm = reflectionBottomCm;
  const placement = {
    bottomMinCm,
    bottomMaxCm,
    reflectionBottomCm,
    note:
      bottomMinCm === 0
        ? `理论反射区底边约距地 ${reflectionBottomCm}cm；这款镜子更高，可落地靠墙或把镜底装在距地 ${bottomMinCm}–${bottomMaxCm}cm 区间。`
        : `理论反射区底边约距地 ${reflectionBottomCm}cm；建议镜底安装在距地 ${bottomMinCm}–${bottomMaxCm}cm 区间，或直接落地摆放。`,
  };

  const heightSlackCm = sku.heightCm - needHeightCm;
  const widthSlackCm = sku.widthCm - needWidthCm;
  const fit =
    heightSlackCm >= 15 && widthSlackCm >= 8
      ? { label: '余量宽裕', tone: 'good' }
      : heightSlackCm >= 0 && widthSlackCm >= 0
        ? { label: '刚好合适', tone: 'good' }
        : { label: '接近下限', tone: 'warn' };

  return {
    ok: true,
    path: 'manual',
    input,
    sku: { ...sku },
    fit,
    metrics: {
      eyeCm,
      theoryMinHeightCm,
      shoulderCm,
      needHeightCm,
      needWidthCm,
      heightSlackCm,
      widthSlackCm,
    },
    distance,
    placement,
    reasons,
    headline: `推荐 ${sku.name}`,
  };
}

// 姿势对齐路径把画面测量结果并入同一份建议：尺寸仍来自共享设置，
// 对齐指标只给出取景判读与距离修正建议。
export function recommendWithAlignment(rawInput, alignment) {
  const base = recommend(rawInput);
  if (!alignment || !alignment.status) return { ...base, path: 'pose', alignment: null };
  const hints = [];
  let suggestedDistanceCm = base.input.distanceCm;
  if (alignment.status === 'too-far' || alignment.status === 'no-person') {
    hints.push('画面中人物占比偏小：请向摄像头/镜子靠近，或在设置里把距离改小后重新出建议。');
    suggestedDistanceCm = clampNumber(base.input.distanceCm - 30, 40, 400, base.input.distanceCm);
  } else if (alignment.status === 'too-near') {
    hints.push('画面中人物偏大、头顶或脚底接近边缘：请后退，或换用更大尺寸的镜子。');
    suggestedDistanceCm = clampNumber(base.input.distanceCm + 30, 40, 400, base.input.distanceCm);
  } else if (alignment.status === 'offset') {
    hints.push('人物偏离画面中心：左右移动到中央引导框内，尺寸建议本身不受影响。');
  } else if (alignment.status === 'aligned') {
    hints.push('姿势与引导框对齐良好，当前尺寸设置与取景一致。');
  } else {
    hints.push('请按 overlay 引导微调站位，对齐后建议会保持当前尺寸设置。');
  }
  return {
    ...base,
    path: 'pose',
    alignment: {
      status: alignment.status,
      statusText: alignment.statusText,
      score: alignment.score,
      coverage: alignment.coverage,
      centerX: alignment.cx,
      suggestedDistanceCm,
    },
    alignmentHints: hints,
  };
}
