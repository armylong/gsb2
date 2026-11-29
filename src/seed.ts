import type { AppState } from './types';

const now = Date.now();
const t = (text: string, minsAgo = 0) => ({
  text,
  updatedAt: now - minsAgo * 60_000,
});

/**
 * 内置示例，刻意覆盖三种情况：
 * - sharedNote：两条线路共用的校对说明
 * - R2 对 S02 有线路独有讲词（override）
 * - S03 陶瓷厅没有儿童版，用于演示回退 / 标缺失
 */
export function createInitialState(): AppState {
  return {
    version: 1,
    sharedNote:
      '共用说明：每段讲词建议控制在 120 字以内；儿童版避免生僻字，可用提问开头。修改公共讲词前，先看右侧「影响线路」预览。',
    settings: {
      childFallback: 'normal',
    },
    history: [],
    stops: [
      {
        id: 'stop-s01',
        code: 'S01',
        title: '序厅',
        speech: {
          normal: t('欢迎来到本馆。序厅以时间轴呈现城市千年变迁，请先抬头看穹顶的水系图。'),
          child: t('小朋友好！先抬头看看头顶的大水网，找找你家住在河的哪一边？'),
        },
      },
      {
        id: 'stop-s02',
        code: 'S02',
        title: '青铜器厅',
        speech: {
          normal: t('本厅核心是商代青铜鼎。注意鼎腹的饕餮纹，器壁厚度均匀，代表当时范铸工艺的最高水平。'),
          child: t('看这只三千岁的大铜锅！上面的怪兽叫饕餮，睁大眼睛找找它有几只角。'),
        },
      },
      {
        id: 'stop-s03',
        code: 'S03',
        title: '陶瓷厅',
        speech: {
          // 刻意不提供儿童版，演示回退规则
          normal: t('这里按釉色排列青瓷、白瓷与彩瓷。宋代汝窑天青釉存世不足百件，本馆藏有一件残器修复件。'),
        },
      },
      {
        id: 'stop-s04',
        code: 'S04',
        title: '书画厅',
        speech: {
          normal: t('本厅展出水墨长卷，注意画中人物的「以形写神」笔法。灯光调暗是为了保护绢本颜料。'),
          child: t('这幅长画像一条长长的故事带，跟着画里的小船走，看看船上的人在做什么。'),
        },
      },
      {
        id: 'stop-s05',
        code: 'S05',
        title: '自然标本厅',
        speech: {
          normal: t('本厅展示本地地层出土的古生物化石，从三叶虫到猛犸象，时间跨度超过五亿年。'),
          child: t('哇，真的大骨头！猜猜猛犸象的牙齿和你的牙刷，谁更大？'),
        },
      },
      {
        id: 'stop-s06',
        code: 'S06',
        title: '互动体验区',
        speech: {
          normal: t('这里可动手操作文物拓印与文物拼图，体验项目每整点开放一场，每场限二十人。'),
          child: t('动手时间到！印一张自己的青铜器贴纸，再把碎陶罐拼回去吧。'),
        },
      },
      {
        id: 'stop-s07',
        code: 'S07',
        title: '出口与文创',
        speech: {
          normal: t('参观到此结束。出口旁的文创区有售图录与青铜器造型书签，欢迎选购。'),
          child: t('参观结束啦！别忘了在门口盖一个纪念章，证明你今天是小小考古家。'),
        },
      },
    ],
    routes: [
      {
        id: 'route-classic',
        name: '经典人文线',
        description:
          '线路独有说明：面向成年观众，约 90 分钟，侧重历史与工艺讲解；书画厅内禁止使用闪光灯。',
        stopCodes: ['S01', 'S02', 'S03', 'S04', 'S06'],
        overrides: [],
      },
      {
        id: 'route-family',
        name: '亲子探索线',
        description:
          '线路独有说明：面向 6–12 岁亲子家庭，约 60 分钟，每站配一个互动提问；自然标本厅周末有志愿者讲解。',
        stopCodes: ['S01', 'S02', 'S03', 'S05', 'S06', 'S07'],
        overrides: [
          {
            stopId: 'stop-s02',
            speech: {
              // 线路独有讲词：亲子线在青铜器厅换了更口语的普通版
              normal: t('咱们眼前这只大铜鼎有三千多岁啦。古人用它煮肉祭祀，仔细看肚子上那张怪兽脸。', 30),
            },
          },
        ],
      },
    ],
  };
}
