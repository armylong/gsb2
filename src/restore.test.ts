import { describe, expect, it } from 'vitest';
import { buildPreview } from './components/RestoreDialog';
import { emptyProof, isSegmentEmpty } from './layout';
import type { ProofData } from './types';

describe('buildPreview 捡回预览', () => {
  it('只替换被勾选的段，其余草稿保留', () => {
    const draft = emptyProof();
    draft.title.text = '草稿标题';
    draft.signature.text = '草稿署名';
    draft.ring.text = '草稿外圈';

    const source = emptyProof();
    source.title.text = '旧版标题';
    source.signature.text = '旧版署名';
    source.ring.text = '旧版外圈';

    const preview = buildPreview(draft, source, ['title']);
    expect(preview.title.text).toBe('旧版标题');
    expect(preview.signature.text).toBe('草稿署名');
    expect(preview.ring.text).toBe('草稿外圈');
    // 原草稿不被修改
    expect(draft.title.text).toBe('草稿标题');
  });

  it('整面捡回三段全部来自旧版', () => {
    const draft = emptyProof();
    draft.title.text = '草';
    const source = emptyProof();
    source.title.text = '旧';
    source.signature.text = '署';
    source.ring.text = '圈';
    const preview = buildPreview(draft, source, ['title', 'signature', 'ring']);
    expect(preview).toEqual(source);
  });

  it('旧版缺段被捡回时，预览对应段为空，供确认前说明', () => {
    const draft = emptyProof();
    draft.signature.text = '当前署名';
    const source = emptyProof(); // 署名缺失
    const preview = buildPreview(draft, source, ['signature']);
    expect(isSegmentEmpty(preview.signature.text)).toBe(true);
    // 当前草稿在确认前不变
    expect(draft.signature.text).toBe('当前署名');
  });

  it('对齐方式随段一起捡回', () => {
    const draft: ProofData = emptyProof();
    const source = emptyProof();
    source.title = { text: '旧标题', align: 'left' };
    const preview = buildPreview(draft, source, ['title']);
    expect(preview.title.align).toBe('left');
  });
});
