// 故障说明抽屉 —— 短稿（值班速查）。
// 优化版中这是独立异步 chunk（src/drawer/docs/short.js），
// 深链 #fault=short 直达时才请求；基线版则被静态打进主 bundle。
import { section, callout, table } from './doc-helpers.js';
import { waterfallFigure } from './figures.js';

export const shortDoc = {
  id: 'short',
  tabLabel: '短稿 · 速查',
  title: '故障说明 · 值班短稿',
  docTitle: '光谱实验台故障速查（短稿）',
  html: [
    section(
      '01',
      '先认纹理，再动手',
      `<p>主屏的滚动颜色条是<strong>生成信号</strong>的光谱瀑布：横轴是时间（一屏 240 列、每列 50&nbsp;ms，右缘为当前时刻），纵轴是 120–1000&nbsp;MHz 频率，颜色越亮代表相对强度越高（右侧色标 −60～0&nbsp;dB）。</p>
      ${table(
        ['颜色条上的表现', '对应故障', '处置条目'],
        [
          [
            '一段频带周期性整片变暗',
            '<span class="tag tag--crit">探测器掉线</span>',
            '见 02',
          ],
          [
            '开头几列整屏偏亮、红黄溢出',
            '<span class="tag tag--crit">饱和削顶</span>',
            '见 03',
          ],
          [
            '固定频率亮线 + 周期扫频亮线 + 偶发亮斑',
            '<span class="tag tag--warn">干扰 / 瞬态</span>',
            '见 04',
          ],
        ]
      )}
      ${waterfallFigure({
        cellsX: 36,
        cellsY: 16,
        seedOffset: 1,
        caption:
          '图 1 · 短稿配图：用与主屏相同的种子 49445 信号渲染的缩略瀑布，可直接和主屏当前滚动列对照。',
      })}`
    ),
    section(
      '02',
      '频带整片变黑：探测器掉线',
      `<p>当颜色条上 <code>520–720&nbsp;MHz</code> 一带出现约 44 列（约 2.2&nbsp;s）的暗色窗口，且每个 360 列周期重复一次，说明该频段探测通道在窗口内被门控关闭，信号被压到原值的 12%。</p>
      <ol>
        <li>打开长图文第 4 章，对照掉线窗口的时间位置；</li>
        <li>检查探头供电与门控使能信号，确认采集端没有触发静默；</li>
        <li>恢复后观察至少两个 360 列周期，暗色窗口应消失。</li>
      </ol>
      ${callout('短稿只给判定与首步处置；接线、寄存器与复测记录见<a href="#fault=long" data-goto-long="1">长图文第 4 章</a>。')}`
    ),
    section(
      '03',
      '整屏偏亮：饱和削顶',
      `<p>每个周期最前 8 列出现宽带强输出、颜色顶到色标最亮的黄白，是前端饱和削顶的生成签名。真实装置上对应输入电平超过 12&nbsp;bit 量程。</p>
      <ol>
        <li>把前端衰减加一档（或下调源输出 6&nbsp;dB）；</li>
        <li>观察亮带是否不再顶到 0&nbsp;dB 色标；</li>
        <li>记录饱和频次，写入值班台账。</li>
      </ol>
      ${callout('注意：饱和期间的列数据不可用于谱分析，长图文第 5 章给出剔除规则。', true)}`
    ),
    section(
      '04',
      '固定亮线、扫频线与偶发亮斑',
      `<p><code>370&nbsp;MHz</code> 处常年存在一条慢调制亮线，是固定干扰；每 160 列从低频扫到高频的亮线是周期 chirp（实验激励的一部分，<strong>不是故障</strong>）；每周期 300–312 列的孤立亮斑是瞬态 burst。</p>
      <ul>
        <li>固定亮线电平异常升高时，检查同机房开关电源与接地；</li>
        <li>burst 频次突然增加，按长图文第 6 章排查周边脉冲设备；</li>
        <li>chirp 形状改变才需要怀疑信号源漂移。</li>
      </ul>`
    ),
    section(
      '05',
      '恢复确认与升级条件',
      `<p>处置完成后，在主屏把滚动速度调到 <strong>1×</strong> 以上连续观察 30&nbsp;s，并确认：颜色条滚动不卡顿、调速与暂停即时响应、抽屉滚动时颜色条仍持续更新。</p>
      ${table(
        ['检查项', '通过标准'],
        [
          ['三类故障纹理', '按周期出现且与台账时间吻合'],
          ['动画帧率', '抽屉长文滚动时无连续长帧（见性能记录）'],
          ['重复开合抽屉', '动画任务不叠加、计数不增长'],
        ]
      )}
      ${callout('若掉线窗口连续两个周期不消失，或滚动颜色条出现明显掉帧，立即切换到<a href="#fault=long" data-goto-long="1">长图文</a>按章节流程升级处理。')}`
    ),
  ].join(''),
};

export default shortDoc;
