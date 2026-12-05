/* 纯逻辑自检: 不依赖浏览器, 用 `npm run selftest` (tsx) 运行 */
import assert from 'node:assert/strict';
import { createSampleState } from '../src/data/sample';
import {
  resolveDrop,
  commitDrop,
  moveGroupAdjacent,
  addPhoto,
  removePhoto,
  setWideSpec,
  setNarrowSpec,
  auditState,
  auditSummary,
  buildExport,
  parseImport,
  sameOrder,
} from '../src/lib/model';
import type { ExhibitionState } from '../src/types';

let passed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}`);
    throw e;
  }
}

console.log('1. 样例数据');
const s0 = createSampleState();
check('内置 5 个组 / 17 张图, 含同标题系列与锁定封面', () => {
  assert.equal(s0.groups.length, 5);
  assert.equal(s0.groups.reduce((n, g) => n + g.photos.length, 0), 17);
  const mist = s0.groups.find((g) => g.id === 'g-mist')!;
  assert.equal(mist.photos.length, 4);
  assert.ok(mist.photos.every((p) => p.title === '雾中君山'));
  assert.ok(s0.groups.find((g) => g.lockedCoverPhotoId === 'p-cover-01'));
});
check('两边初始顺序都等于共同布局', () => {
  assert.ok(sameOrder(s0.wide.order, s0.commonOrder));
  assert.ok(sameOrder(s0.narrow.order, s0.commonOrder));
});

console.log('2. 拖拽落点与锁定封面吸附');
check('把第 4 组拖到最前 -> 被锁定封面挡住, 吸附到封面之后(第 2 位)', () => {
  const r = resolveDrop(s0, 'wide', 'g-street', 0);
  assert.equal(r.blocked, true);
  assert.equal(r.pinnedGroupId, 'g-cover');
  assert.deepEqual(r.newOrder, ['g-cover', 'g-street', 'g-mist', 'g-lake', 'g-night']);
  assert.equal(r.gap, 1);
  assert.equal(r.changed, true);
  assert.ok(r.message?.includes('锁定封面'));
});
check('已经紧贴封面的组再往最前拖 -> 吸附到最近可放位(原位), 不变序但给出提示', () => {
  const r = resolveDrop(s0, 'wide', 'g-mist', 0);
  assert.equal(r.blocked, true);
  assert.equal(r.changed, false);
  assert.deepEqual(r.newOrder, s0.wide.order);
});
check('合法的向后拖拽正常改序, 不触发阻挡', () => {
  const r = resolveDrop(s0, 'wide', 'g-lake', 5); // 拖到最后
  assert.equal(r.blocked, false);
  assert.deepEqual(r.newOrder, ['g-cover', 'g-mist', 'g-street', 'g-night', 'g-lake']);
});
check('窄屏没有固定封面约束, 拖到最前直接生效', () => {
  const r = resolveDrop(s0, 'narrow', 'g-street', 0);
  assert.equal(r.blocked, false);
  assert.deepEqual(r.newOrder, ['g-street', 'g-cover', 'g-mist', 'g-lake', 'g-night']);
});
check('commitDrop 后顺序标记为临时改组, 且可恢复', () => {
  const { state: s1, resolution } = commitDrop(s0, 'wide', 'g-street', 0);
  assert.equal(resolution.changed, true);
  assert.equal(s1.wide.orderCustomized, true);
  assert.deepEqual(s1.wide.order, ['g-cover', 'g-street', 'g-mist', 'g-lake', 'g-night']);
});

console.log('3. 键盘 / 按钮相邻移动');
check('Alt+↓ 等价于与相邻组交换', () => {
  let s = s0;
  let r = moveGroupAdjacent(s, 'wide', 'g-street', -1); // 3 -> 2
  assert.ok(r.moved);
  s = r.state;
  assert.deepEqual(s.wide.order, ['g-cover', 'g-mist', 'g-street', 'g-lake', 'g-night']);
  r = moveGroupAdjacent(s, 'wide', 'g-street', -1); // 2 -> 1
  assert.ok(r.moved);
  s = r.state;
  assert.deepEqual(s.wide.order, ['g-cover', 'g-street', 'g-mist', 'g-lake', 'g-night']);
  const blocked = moveGroupAdjacent(s, 'wide', 'g-street', -1); // 想越过锁定封面
  assert.equal(blocked.moved, false);
  assert.ok(blocked.blocked?.includes('锁定封面'));
});
check('锁定封面组本身不能移动', () => {
  const r = moveGroupAdjacent(s0, 'wide', 'g-cover', 1);
  assert.equal(r.moved, false);
  assert.ok(r.blocked?.includes('锁定封面组'));
});
check('边界移动给出提示而非崩溃', () => {
  const r = moveGroupAdjacent(s0, 'narrow', 'g-cover', -1);
  assert.equal(r.moved, false);
  assert.ok(r.blocked);
});

console.log('4. 公共组增删 -> 继承审计');
check('初始审计: 10 条全部可继承', () => {
  const items = auditState(s0);
  assert.equal(items.length, 10);
  assert.deepEqual(auditSummary(items), { inherit: 10, review: 0 });
});
check('撤掉锁定封面: 宽屏该组需核对, 窄屏仍可继承', () => {
  const s1 = removePhoto(s0, 'g-cover', 'p-cover-01');
  const items = auditState(s1);
  const wideCover = items.find((i) => i.profileId === 'wide' && i.groupId === 'g-cover')!;
  const narrowCover = items.find((i) => i.profileId === 'narrow' && i.groupId === 'g-cover')!;
  assert.equal(wideCover.status, 'review');
  assert.equal(narrowCover.status, 'inherit');
  const sum = auditSummary(items);
  assert.equal(sum.review, 1);
  assert.equal(sum.inherit, 9);
});
check('给《雾中君山》加图: 数量 +1, 两个尺寸仍全部可继承', () => {
  const s1 = addPhoto(s0, 'g-mist');
  const mist = s1.groups.find((g) => g.id === 'g-mist')!;
  assert.equal(mist.photos.length, 5);
  assert.equal(mist.photos.at(-1)?.title, '雾中君山');
  assert.equal(auditSummary(auditState(s1)).review, 0);
});
check('撤掉宽屏指定封面(非锁定组)也会被标为需核对', () => {
  let s1 = setWideSpec(s0, 'g-mist', { coverPhotoId: 'p-mist-02' });
  s1 = removePhoto(s1, 'g-mist', 'p-mist-02');
  const item = auditState(s1).find((i) => i.profileId === 'wide' && i.groupId === 'g-mist')!;
  assert.equal(item.status, 'review');
});

console.log('5. 导出 / 导入往返');
function roundtrip(s: ExhibitionState): ExhibitionState {
  const json = buildExport(s);
  const parsed = parseImport(json);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.state;
}

check('富编辑后导出再读回: 两边顺序与各自特殊摆法完全重现', () => {
  let s = s0;
  s = commitDrop(s, 'wide', 'g-street', 0).state; // 吸附后的宽屏顺序
  s = moveGroupAdjacent(s, 'narrow', 'g-night', -1).state; // 窄屏相邻移动
  s = setWideSpec(s, 'g-mist', { mode: 'hero', coverSpan: 11, thumbSpan: 2, coverPhotoId: 'p-mist-03' });
  s = setWideSpec(s, 'g-lake', { coverSpan: 6, thumbSpan: 4 });
  s = setNarrowSpec(s, 'g-lake', { layout: 'grid3' });
  s = setNarrowSpec(s, 'g-street', { layout: 'stack' });
  s = addPhoto(s, 'g-mist');

  const back = roundtrip(s);
  assert.deepEqual(back.wide.order, s.wide.order);
  assert.deepEqual(back.narrow.order, s.narrow.order);
  assert.equal(back.wide.orderCustomized, s.wide.orderCustomized);
  assert.equal(back.narrow.orderCustomized, s.narrow.orderCustomized);
  assert.deepEqual(back.wide.specs['g-mist'], s.wide.specs['g-mist']);
  assert.deepEqual(back.wide.specs['g-lake'], s.wide.specs['g-lake']);
  assert.deepEqual(back.narrow.specs['g-lake'], s.narrow.specs['g-lake']);
  assert.deepEqual(back.narrow.specs['g-street'], s.narrow.specs['g-street']);
  assert.equal(back.groups.length, s.groups.length);
  assert.equal(back.groups.find((g) => g.id === 'g-mist')!.photos.length, 5);
  assert.ok(back.groups.find((g) => g.id === 'g-cover')!.lockedCoverPhotoId === 'p-cover-01');
});

check('含失效锁定引用的数据也能往返, 且导入后审计仍能点出需核对', () => {
  const s = removePhoto(s0, 'g-cover', 'p-cover-01');
  const back = roundtrip(s);
  assert.equal(back.groups.find((g) => g.id === 'g-cover')!.lockedCoverPhotoId, 'p-cover-01');
  assert.equal(auditSummary(auditState(back)).review, 1);
});

check('导入拒绝坏 JSON / 缺组数据', () => {
  assert.equal(parseImport('{not json').ok, false);
  assert.equal(parseImport(JSON.stringify({ foo: 1 })).ok, false);
  assert.equal(parseImport(JSON.stringify({ groups: [] })).ok, false);
});

check('导入裸 state(无外壳)也能识别, 并补全缺失 profile', () => {
  const bare = {
    ...s0,
    wide: { id: 'wide', name: '宽屏版面', order: [...s0.wide.order], orderCustomized: false, specs: {} },
    narrow: { id: 'narrow', name: '窄屏版面', order: [...s0.narrow.order], orderCustomized: false, specs: {} },
  };
  const r = parseImport(JSON.stringify(bare));
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.state.wide.specs['g-mist'].coverSpan, 7); // 默认值补全
    assert.equal(r.state.narrow.specs['g-lake'].layout, 'stack');
  }
});

console.log(`\n全部通过: ${passed} 组断言场景`);
