import { iconSets, getIconDef, resolveIcon, buildStandaloneSvg, geometryFingerprint } from '../src/icons/index';
import type { ExportInstance } from '../src/icons/index';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.error(`  ✗ ${name} ${detail}`);
  }
};

console.log('== 1. 同名图标几何不同 ==');
const ah = getIconDef('aurora', 'home')!;
const mh = getIconDef('meridian', 'home')!;
check('home 两套引用不同 part', ah.layers[0].partId !== mh.layers[0].partId);
check('几何指纹不同', geometryFingerprint(ah) !== geometryFingerprint(mh));
const ra = resolveIcon(ah, 'light');
const rm = resolveIcon(mh, 'light');
check('各自镂空独立解析', ra.cutoutLayerIds[0] === 'door' && rm.cutoutLayerIds[0] === 'window');

console.log('== 2. 主题默认色 + 实例覆盖 ==');
const light = resolveIcon(ah, 'light');
const dark = resolveIcon(ah, 'dark');
const bodyLight = light.layers.find((l) => l.layerId === 'body')!;
const bodyDark = dark.layers.find((l) => l.layerId === 'body')!;
check('浅色/深色渐变停靠色不同',
  light.gradients[0].stops[0].color !== dark.gradients[0].stops[0].color,
  `${light.gradients[0].stops[0].color} vs ${dark.gradients[0].stops[0].color}`);
const overridden = resolveIcon(ah, 'dark', { body: '#ff0000' });
const ob = overridden.layers.find((l) => l.layerId === 'body')!;
check('覆盖色固定且不随主题', ob.color === '#ff0000' && ob.source === 'override');
const other = resolveIcon(ah, 'dark');
check('未覆盖实例仍走默认', other.layers[0].source === 'gradient');

console.log('== 3. 共享小图形 ==');
const spark = getIconDef('meridian', 'spark')!;
const gift = getIconDef('aurora', 'gift')!;
check('spark 整枚由 shared 部件组成', spark.layers.every((l) => l.partId.startsWith('shared.')));
check('gift 也引用 shared.sparkle', gift.layers.some((l) => l.partId === 'shared.sparkle'));
const sparkOverride = resolveIcon(spark, 'light', { sparkle: '#123456' });
check('只改 spark 实例的 sparkle', sparkOverride.layers[0].color === '#123456');
const giftUnaffected = resolveIcon(gift, 'light');
const giftSparkle = giftUnaffected.layers.find((l) => l.partId === 'shared.sparkle')!;
check('gift 的 sparkle 不受影响', giftSparkle.color === iconSets.aurora.palette.primary.light);

console.log('== 4. 导出独立 SVG 自包含 ==');
const instances: ExportInstance[] = [
  { uid: 'inst-aaa', setId: 'aurora', iconName: 'home', size: 40, overrides: {} },
  { uid: 'inst-bbb', setId: 'meridian', iconName: 'home', size: 40, overrides: { body: '#abcdef' } },
  { uid: 'inst-ccc', setId: 'aurora', iconName: 'gift', size: 44, overrides: {} },
  { uid: 'inst-ddd', setId: 'meridian', iconName: 'spark', size: 44, overrides: {} },
];
const svg = buildStandaloneSvg(instances, { theme: 'light' });
check('带 xml 命名空间', svg.includes('xmlns="http://www.w3.org/2000/svg"'));
check('内嵌清单', svg.includes('icon-proof-manifest') && svg.includes('icon-proof/1'));
check('每枚独立命名空间', svg.includes('exp-inst-aaa-mask') && svg.includes('exp-inst-bbb-mask'));
check('覆盖色被内联', svg.includes('#abcdef'));
check('镂空 mask 内联', (svg.match(/<mask /g) ?? []).length >= 2);
check('渐变内联', (svg.match(/<linearGradient /g) ?? []).length >= 3);
check('无外部引用', !/(href|url\(http|@import|class=)/.test(svg));
const manifestMatch = svg.match(/<metadata id="icon-proof-manifest">(.*?)<\/metadata>/);
check('metadata JSON 可解析', !!manifestMatch);
if (manifestMatch) {
  const m = JSON.parse(manifestMatch[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'"));
  check('清单含 4 枚实例', m.instances.length === 4);
  check('清单带几何指纹', typeof m.instances[0].geometryFingerprint === 'string');
}

console.log('== 5. 缺料 ==');
const withMissing = buildStandaloneSvg(
  [instances[2], instances[3]],
  { theme: 'light', removedPartIds: new Set(['shared.sparkle']) },
);
check('缺料出现 data-missing-part 标记', withMissing.includes('data-missing-part="shared.sparkle"'));
const giftResolved = resolveIcon(gift, 'light', {}, new Set(['shared.sparkle']));
check('缺料记录在 missingPartIds', giftResolved.missingPartIds.includes('shared.sparkle'));
const rocket = getIconDef('meridian', 'rocket')!;
const rocketResolved = resolveIcon(rocket, 'light', {}, new Set(['shared.sparkle']));
check('不依赖缺料的 layer 仍有 path', rocketResolved.layers.every((l) => l.partId !== 'shared.sparkle' ? l.d !== null : true));
check('rocket 仅 sparkle 缺失', rocketResolved.missingPartIds.join() === 'shared.sparkle');
const unaffected = resolveIcon(ah, 'light', {}, new Set(['shared.sparkle']));
check('home 完全不受缺料影响', unaffected.missingPartIds.length === 0 && unaffected.layers.every((l) => l.d !== null));

console.log('== 6. 深色导出 ==');
const darkSvg = buildStandaloneSvg([instances[0]], { theme: 'dark' });
check('深色导出底色', darkSvg.includes('fill="#1c1917"'));
check('深色停靠色被写入', darkSvg.includes(iconSets.aurora.palette.primary.dark));

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
if (failures > 0) process.exit(1);
