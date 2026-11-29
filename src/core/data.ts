import type {
  CardId,
  CourseSpec,
  MaterialCard,
  Occurrence,
  OccurrenceKey,
  Textbook,
} from './types';
import { validateTextbook } from './selection';

/**
 * Fake but fixed textbook data. Version 1 is the original课本; version 2
 * simulates a later revision that appends new cards to existing sections and
 * appends a brand-new section that references an already-picked card.
 */

const CARD_LIBRARY: MaterialCard[] = [
  { id: 'c-water-cycle', title: '水循环全景图', note: '蒸发—凝结—降水—径流，一张图串起整章。', kind: '示意图', icon: '水', hue: 205 },
  { id: 'c-jar-condense', title: '玻璃杯结露实拍', note: '冰水杯壁的水珠，学生最熟悉的凝结证据。', kind: '实拍', icon: '露', hue: 188 },
  { id: 'c-rain-gauge', title: '雨量器读数', note: '同一场雨里三个雨量器的对比照片。', kind: '实拍', icon: '雨', hue: 214 },
  { id: 'c-cloud-types', title: '云的类型图表', note: '积云、层云、卷云的外形与高度示意。', kind: '图表', icon: '云', hue: 262 },
  { id: 'c-lake-evap', title: '湖面蒸发动画', note: '四帧动画，展示水面到空中的水汽。', kind: '动画', icon: '蒸', hue: 168 },
  { id: 'c-soil-absorb', title: '土壤吸水对比', note: '沙土、壤土、黏土吸水速度柱状图。', kind: '图表', icon: '土', hue: 40 },
  { id: 'c-leaf-stoma', title: '叶表皮气孔显微图', note: '显微镜下的气孔开合，植物蒸腾的关键结构。', kind: '实拍', icon: '叶', hue: 140 },
  { id: 'c-plant-transpire', title: '植物蒸腾装置', note: '套袋植物袋壁水珠的连续三小时记录。', kind: '实拍', icon: '植', hue: 118 },
  { id: 'c-mountain-rain', title: '山地迎风坡降雨', note: '地形抬升导致降雨的经典示意图。', kind: '示意图', icon: '山', hue: 22 },
  { id: 'c-river-basin', title: '河流流域示意', note: '支流汇入干流，标注集水区范围。', kind: '示意图', icon: '河', hue: 198 },
  { id: 'c-dam-flow', title: '水库调度示意', note: '蓄水、泄洪与下游流量的关系。', kind: '示意图', icon: '坝', hue: 230 },
  { id: 'c-groundwater', title: '地下水剖面', note: '含水层、隔水层与地下水位剖面图。', kind: '示意图', icon: '井', hue: 184 },
  { id: 'c-temperature', title: '气温曲线图', note: '一天中气温随太阳高度变化的折线。', kind: '图表', icon: '温', hue: 8 },
  { id: 'c-wind-vane', title: '风向标实拍', note: '操场上的风向标，箭头指向来风方向。', kind: '实拍', icon: '风', hue: 196 },
  { id: 'c-humidity', title: '湿度计读数', note: '干湿球湿度计的特写与读数方法。', kind: '实拍', icon: '湿', hue: 172 },
  { id: 'c-weather-map', title: '简易天气图', note: '高压、低压、锋面符号的读图练习。', kind: '图表', icon: '天', hue: 226 },
  { id: 'c-seasons', title: '四季成因动画', note: '地轴倾角与公转位置的四段动画。', kind: '动画', icon: '季', hue: 30 },
  { id: 'c-moon-phase', title: '月相变化图', note: '一个月的月相排成环形示意。', kind: '示意图', icon: '月', hue: 250 },
  { id: 'c-solar-altitude', title: '太阳高度角测量', note: '立杆测影的照片，标注不同时段影长。', kind: '实拍', icon: '日', hue: 44 },
  { id: 'c-mirror-shadow', title: '光影反射示意', note: '镜面反射与漫反射的对照图。', kind: '示意图', icon: '光', hue: 50 },
  { id: 'c-lens', title: '凸透镜成像光路', note: '物距变化时像的位置与大小。', kind: '示意图', icon: '镜', hue: 268 },
  { id: 'c-eye-model', title: '眼球成像模型', note: '模型眼与视网膜成像的剖视图。', kind: '示意图', icon: '眼', hue: 212 },
  { id: 'c-rainbow', title: '彩虹形成动画', note: '水滴内两次折射一次反射的动画。', kind: '动画', icon: '虹', hue: 310 },
  { id: 'c-shadow-clock', title: '日晷计时', note: '日晷在不同时刻的影长照片组。', kind: '实拍', icon: '晷', hue: 36 },
];

const CARDS_V1: Record<CardId, MaterialCard> = Object.fromEntries(
  CARD_LIBRARY.map((c) => [c.id, c]),
);

const COURSE_WEATHER: CourseSpec = {
  id: 'weather',
  title: '科学 · 天气与水的旅行',
  shortTitle: '天气课',
  grade: '四年级上',
  accent: '#1f6f8b',
  chapters: [
    {
      id: 'w-1',
      title: '第一章 · 水从哪里来',
      summary: '蒸发、凝结、降水，认识水的循环。',
      sections: [
        { id: 'w-1-1', title: '1.1 水循环', cardIds: ['c-water-cycle', 'c-rain-gauge', 'c-lake-evap'] },
        { id: 'w-1-2', title: '1.2 凝结与露', cardIds: ['c-jar-condense', 'c-cloud-types'] },
        { id: 'w-1-3', title: '1.3 降水的测量', cardIds: ['c-rain-gauge', 'c-mountain-rain', 'c-cloud-types'] },
      ],
    },
    {
      id: 'w-2',
      title: '第二章 · 水在土地里',
      summary: '土壤蓄水、地下水与流域。',
      sections: [
        { id: 'w-2-1', title: '2.1 土壤与水', cardIds: ['c-soil-absorb', 'c-groundwater'] },
        { id: 'w-2-2', title: '2.2 河流与流域', cardIds: ['c-river-basin', 'c-dam-flow'] },
        { id: 'w-2-3', title: '2.3 水与植物', cardIds: ['c-leaf-stoma', 'c-plant-transpire', 'c-water-cycle'] },
      ],
    },
    {
      id: 'w-3',
      title: '第三章 · 天气观测',
      summary: '气温、风、湿度与天气图。',
      sections: [
        { id: 'w-3-1', title: '3.1 气温与风', cardIds: ['c-temperature', 'c-wind-vane', 'c-humidity'] },
        { id: 'w-3-2', title: '3.2 读天气图', cardIds: ['c-weather-map', 'c-cloud-types'] },
        { id: 'w-3-3', title: '3.3 季节与日照', cardIds: ['c-seasons', 'c-solar-altitude'] },
      ],
    },
  ],
};

const COURSE_EARTH: CourseSpec = {
  id: 'earth',
  title: '科学 · 地球与光影',
  shortTitle: '地球课',
  grade: '四年级下',
  accent: '#a05a24',
  chapters: [
    {
      id: 'e-1',
      title: '第一章 · 光与影',
      summary: '反射、折射与成像，从天上的彩虹到桌上的透镜。',
      sections: [
        { id: 'e-1-1', title: '1.1 光的反射', cardIds: ['c-mirror-shadow', 'c-rainbow', 'c-shadow-clock'] },
        { id: 'e-1-2', title: '1.2 透镜成像', cardIds: ['c-lens', 'c-eye-model'] },
      ],
    },
    {
      id: 'e-2',
      title: '第二章 · 昼夜与季节',
      summary: '月相、太阳高度与四季，与天气课互相呼应。',
      sections: [
        { id: 'e-2-1', title: '2.1 月相', cardIds: ['c-moon-phase', 'c-seasons'] },
        { id: 'e-2-2', title: '2.2 太阳与影子', cardIds: ['c-solar-altitude', 'c-shadow-clock', 'c-temperature'] },
      ],
    },
    {
      id: 'e-3',
      title: '第三章 · 地球上的水',
      summary: '同样的水循环图，换一个角度讲地下水与流域。',
      sections: [
        { id: 'e-3-1', title: '3.1 全球水循环', cardIds: ['c-water-cycle', 'c-lake-evap', 'c-mountain-rain'] },
        { id: 'e-3-2', title: '3.2 地下水与流域', cardIds: ['c-groundwater', 'c-river-basin', 'c-dam-flow'] },
      ],
    },
  ],
};

/** Cards introduced only in version 2, realistically scattered. */
const CARD_LIBRARY_V2: MaterialCard[] = [
  { id: 'c-glacier', title: '冰川融水实拍', note: '二年级版本才补入的冰川融水照片。', kind: '实拍', icon: '川', hue: 192, fromVersion: 2 },
  { id: 'c-water-conservation', title: '节水小贴士卡片', note: '新增的课堂延伸卡片，出现在新增小节里。', kind: '示意图', icon: '节', hue: 158, fromVersion: 2 },
  { id: 'c-periscope', title: '潜望镜光路', note: '两块平面镜改变光路，用于观察遮挡物后方。', kind: '示意图', icon: '潜', hue: 240, fromVersion: 2 },
  { id: 'c-pinhole', title: '小孔成像实验', note: '纸板小孔与屏上倒立像的实拍。', kind: '实拍', icon: '孔', hue: 20, fromVersion: 2 },
  { id: 'c-eclipse', title: '日食形成示意', note: '日月地三者的位置与影锥。', kind: '示意图', icon: '食', hue: 278, fromVersion: 2 },
  { id: 'c-water-quality', title: '水质检测记录表', note: '新增小节里的水质检测登记表样例。', kind: '图表', icon: '质', hue: 200, fromVersion: 2 },
];

const CARDS_V2: Record<CardId, MaterialCard> = {
  ...CARDS_V1,
  ...Object.fromEntries(CARD_LIBRARY_V2.map((c) => [c.id, c])),
};

function cloneCourses(courses: CourseSpec[]): CourseSpec[] {
  return courses.map((course) => ({
    ...course,
    chapters: course.chapters.map((chapter) => ({
      ...chapter,
      sections: chapter.sections.map((section) => ({ ...section, cardIds: [...section.cardIds] })),
    })),
  }));
}

function addCardsToSection(courses: CourseSpec[], sectionId: string, cardIds: CardId[]): void {
  const section = findSection(courses, sectionId);
  if (!section) return;
  for (const id of cardIds) {
    if (!section.cardIds.includes(id)) section.cardIds.push(id);
  }
}

function findSection(courses: CourseSpec[], sectionId: string) {
  for (const c of courses) for (const ch of c.chapters) for (const s of ch.sections) if (s.id === sectionId) return s;
  return undefined;
}

function appendSection(courses: CourseSpec[], chapterId: string, section: { id: string; title: string; cardIds: CardId[] }): void {
  const chapter = courses.flatMap((c) => c.chapters).find((ch) => ch.id === chapterId);
  if (chapter) chapter.sections.push(section);
}

function buildV2(): CourseSpec[] {
  const courses = cloneCourses([COURSE_WEATHER, COURSE_EARTH]);
  // Appended material in already-existing sections (one is shared, one sits in
  // a section the teacher is expected to exclude).
  addCardsToSection(courses, 'w-1-1', ['c-glacier', 'c-water-conservation']);
  addCardsToSection(courses, 'w-1-3', ['c-water-quality']);
  addCardsToSection(courses, 'e-3-1', ['c-glacier']);
  addCardsToSection(courses, 'w-2-1', ['c-water-quality']);
  addCardsToSection(courses, 'e-1-2', ['c-pinhole']);
  addCardsToSection(courses, 'e-1-1', ['c-periscope']);
  appendSection(courses, 'e-1', { id: 'e-1-3', title: '1.3 新增 · 小孔与日食', cardIds: ['c-pinhole', 'c-eclipse'] });
  appendSection(courses, 'e-2', { id: 'e-2-3', title: '2.3 新增 · 观测记录', cardIds: ['c-eclipse', 'c-water-quality'] });
  return courses;
}

function normalize(courses: CourseSpec[], cards: Record<CardId, MaterialCard>, version: number): Textbook {
  const textbook: Textbook = { version, courses, cards };
  const problems = validateTextbook(textbook);
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return textbook;
}

export function getTextbook(version: 1 | 2): Textbook {
  if (version === 2) return normalize(buildV2(), CARDS_V2, 2);
  return normalize(cloneCourses([COURSE_WEATHER, COURSE_EARTH]), CARDS_V1, 1);
}

export interface IndexedTextbook {
  textbook: Textbook;
  occurrences: Occurrence[];
  occurrencesByKey: Record<OccurrenceKey, Occurrence>;
  occurrencesByCard: Record<CardId, Occurrence[]>;
  chapterCards: Record<string, CardId[]>;
  sectionOccurrences: Record<string, Occurrence[]>;
}

export function indexTextbook(textbook: Textbook): IndexedTextbook {
  const occurrences: Occurrence[] = [];
  const occurrencesByKey: Record<OccurrenceKey, Occurrence> = {};
  const occurrencesByCard: Record<CardId, Occurrence[]> = {};
  const chapterCards: Record<string, CardId[]> = {};
  const sectionOccurrences: Record<string, Occurrence[]> = {};
  for (const course of textbook.courses) {
    for (const chapter of course.chapters) {
      const chapterKey = `${course.id}/${chapter.id}`;
      chapterCards[chapterKey] = [];
      for (const section of chapter.sections) {
        const sectionKey = `${course.id}/${chapter.id}/${section.id}`;
        sectionOccurrences[sectionKey] = [];
        for (const cardId of section.cardIds) {
          const card = textbook.cards[cardId];
          const occurrence: Occurrence = {
            key: `${sectionKey}#${cardId}`,
            cardId,
            courseId: course.id,
            courseTitle: course.title,
            courseShort: course.shortTitle,
            chapterId: chapter.id,
            chapterTitle: chapter.title,
            sectionId: section.id,
            sectionTitle: section.title,
            chapterKey,
            sectionKey,
            addedInVersion: card.fromVersion ?? 1,
          };
          occurrences.push(occurrence);
          occurrencesByKey[occurrence.key] = occurrence;
          (occurrencesByCard[cardId] ??= []).push(occurrence);
          sectionOccurrences[sectionKey].push(occurrence);
          if (!chapterCards[chapterKey].includes(cardId)) chapterCards[chapterKey].push(cardId);
        }
      }
    }
  }
  return { textbook, occurrences, occurrencesByKey, occurrencesByCard, chapterCards, sectionOccurrences };
}
