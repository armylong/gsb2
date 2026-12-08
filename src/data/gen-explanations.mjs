/**
 * 生成虚构符号的「解释索引」JSON。
 *
 * 设计目的：
 *  - 这是按需加载的大块资源，故意做成体积可观、重复度高（压缩收益明显），
 *    用来在发布检查中对比「原始大小 / 压缩传输 / 浏览器解码后」三个口径。
 *  - 内容全部为虚构课堂符号的教学解释，不含任何真实危险品信息。
 *  - 输出确定（无随机数、无时间戳），保证两次构建产物字节一致、可对账。
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { CATALOG } from './catalog.js';

const here = dirname(fileURLToPath(import.meta.url));

const FILLER_SENTENCES = [
  '本条目仅服务于课堂教具认知练习，所有图形、颜色与措辞均为教学设计，不指向任何现实物品或现场。',
  '讲解时先引导观察外轮廓，再依次说明内部元素与辅助线条，最后让学生用自己的话复述图例。',
  '建议配合卡片排序游戏使用：先散放全部符号卡，再按图例中的主元素分组，限时三分钟完成。',
  '若学生把相邻符号混淆，可对比二者的辅助线条数量与方向，这是本套虚构符号最稳定的区分点。',
  '课堂提问宜采用开放句式，例如询问“你最先注意到哪个元素”，避免暗示唯一标准答案。',
  '复习环节可遮住标题只留图例，让学生根据图案线索回忆符号名称与代码前缀。',
  '本条目的解释文本较长，是为模拟真实手册中可能出现的大段说明，实际教学可按需节选。',
  '所有符号代码均以 CK 前缀开头，代表 classroom（课堂）虚构系列，不与任何外部编码体系兼容。',
];

function expand(symbol, round) {
  const parts = [];
  for (let i = 0; i < 6; i++) {
    const sentence = FILLER_SENTENCES[(round + i) % FILLER_SENTENCES.length];
    parts.push(
      `【讲解 ${round}-${i + 1}｜${symbol.title}（${symbol.code}）】${sentence}` +
        `围绕“${symbol.legend}”这一主图案，可以从 ${symbol.keywords.join('、')} 等关键词切入；` +
        `重复练习时保持卡片顺序一致，便于学生建立稳定的视觉记忆。`
    );
  }
  return parts.join('\n');
}

const ROUNDS = 6;

const records = CATALOG.map((symbol, index) => {
  const sections = [];
  for (let round = 1; round <= ROUNDS; round++) {
    sections.push({
      heading: `${symbol.title} · 讲解轮次 ${round}`,
      text: expand(symbol, index + round),
    });
  }
  return {
    id: symbol.id,
    code: symbol.code,
    title: symbol.title,
    legend: symbol.legend,
    summary: `虚构符号 ${symbol.code} 的课堂讲解索引：图例为“${symbol.legend}”，共 ${ROUNDS} 轮讲解与复习建议。`,
    sections,
  };
});

const payload = {
  schema: 'classroom-fictional-explanations/v1',
  notice: '全部条目为虚构课堂教学符号，与现实危险品标识无关。',
  generatedBy: 'src/data/gen-explanations.mjs',
  count: records.length,
  records,
};

const out = join(here, 'explanations.json');
writeFileSync(out, JSON.stringify(payload, null, 2) + '\n', 'utf8');

const raw = Buffer.byteLength(JSON.stringify(payload, null, 2) + '\n');
const gz = await import('node:zlib').then((z) => z.gzipSync(Buffer.from(JSON.stringify(payload))).length);
console.log(`explanations.json: ${raw} bytes raw, ~${gz} bytes gzip, ${records.length} records`);
