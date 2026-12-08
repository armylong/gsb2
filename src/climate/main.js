// 气候档案路径：与风向故事页共用同一份 legend 模块（验证共享 chunk 的跨路径缓存）。
import { layout, mount } from '../shared/layout.js';
import { legendHTML } from '../shared/legend.js';
import '../wind/wind.css';

document.body.insertAdjacentHTML('afterbegin', layout('climate'));

mount(`
  <section class="card">
    <h1>气候档案</h1>
    <p>本路径与“风向故事”引用同一份图例模块，用于验证共享 chunk 在另一条路径上同样命中缓存。</p>
  </section>
  ${legendHTML()}
`);
