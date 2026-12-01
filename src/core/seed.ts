import type { ChronicleState, Relation, Source } from './types';

/**
 * 内置演示材料（全部为虚构的人名与资料）。
 * 分两组：
 *  A. 南城纺织厂访谈组 —— 资料间可以前后参照，把模糊范围逐步推小；
 *  B. 码头行会访谈组 —— 三条"早于"关系构成循环矛盾。
 */

export const SEED_STATE: ChronicleState = (() => {
  const sources: Source[] = [
    {
      id: 's_chen',
      title: '陈秀兰口述访谈（第一次）',
      kind: '访谈',
      informant: '陈秀兰',
      text:
        '问：您还记得搬到南城是什么时候吗？\n' +
        '答：记不准了，反正就是二十年代后期的事，兵荒马乱的。\n' +
        '问：周先生那封回信呢？\n' +
        '答：那信搬家以后才收到的，具体日子信上也没落，就说开春的事。\n' +
        '问：后来夜校呢？\n' +
        '答：夜校是先办起来的，进厂在后面。',
      citations: [
        {
          eventId: 'e_move',
          quote: '记不准了，反正就是二十年代后期的事，兵荒马乱的。',
          dating: {
            kind: 'range',
            start: { year: 1926 },
            end: { year: 1929 },
          },
        },
        {
          eventId: 'e_letter',
          quote: '那信搬家以后才收到的，具体日子信上也没落，就说开春的事。',
        },
        { eventId: 'e_night', quote: '夜校是先办起来的，进厂在后面。' },
      ],
    },
    {
      id: 's_diary',
      title: '林文昭日记残页',
      kind: '日记',
      informant: '林文昭',
      text:
        '残页一：民国十七年九月，与秀兰等在城南祠堂筹办工人夜校，名册已立。\n' +
        '残页二：腊月雪夜，秀兰言及周先生回信已到，展读数遍，信中只称开春。\n' +
        '残页三：次年风潮之后，秀兰始入纺织厂做工，年份约在民国十五年至十八年间，月份无考。',
      citations: [
        {
          eventId: 'e_night',
          quote: '民国十七年九月，与秀兰等在城南祠堂筹办工人夜校，名册已立。',
          dating: { kind: 'exact', date: { year: 1928, month: 9 } },
        },
        {
          eventId: 'e_letter',
          quote: '腊月雪夜，秀兰言及周先生回信已到，展读数遍，信中只称开春。',
        },
        {
          eventId: 'e_factory',
          quote: '次年风潮之后，秀兰始入纺织厂做工，年份约在民国十五年至十八年间，月份无考。',
          dating: {
            kind: 'range',
            start: { year: 1926 },
            end: { year: 1929 },
          },
        },
      ],
    },
    {
      id: 's_zhou',
      title: '周明远书信（残件）',
      kind: '书信',
      informant: '周明远',
      text:
        '秀兰如晤：前信所述开春聚会一事，只得再延。闻南城纱厂将有停工风潮，诸事当心。\n' +
        '（信封邮戳残缺，仅存"十七年"字样。）',
      citations: [
        {
          eventId: 'e_letter',
          quote: '信封邮戳残缺，仅存"十七年"字样。',
          dating: { kind: 'exact', date: { year: 1928 } },
        },
        {
          eventId: 'e_strike',
          quote: '闻南城纱厂将有停工风潮，诸事当心。',
        },
      ],
    },
    {
      id: 's_archive',
      title: '南城纱厂档案摘录',
      kind: '档案',
      informant: '南城档案馆（藏）',
      text:
        '档案载：民国十七年十二月三日，本厂工人集会请愿，事平后陆续复工。\n' +
        '又载：风潮后添雇女工一批，陈姓在列，入厂登记月份磨泐不清。',
      citations: [
        {
          eventId: 'e_strike',
          quote: '民国十七年十二月三日，本厂工人集会请愿，事平后陆续复工。',
          dating: { kind: 'exact', date: { year: 1928, month: 12, day: 3 } },
        },
        {
          eventId: 'e_factory',
          quote: '风潮后添雇女工一批，陈姓在列，入厂登记月份磨泐不清。',
        },
      ],
    },
    {
      id: 's_dock',
      title: '码头行会老人口述（互相矛盾的一组）',
      kind: '访谈',
      informant: '码头行会老人（三人合访）',
      text:
        '甲：先有拜码头的事，后才开的公所。\n' +
        '乙：不对，公所开了之后才拜的码头；我只记得火并是公所开张前的乱子。\n' +
        '丙：你们都记错了，火并完了才有人想着拜码头。\n' +
        '（三人口述形成"拜码头—公所—火并"首尾相接的循环，且均无年份可考。）',
      citations: [
        { eventId: 'e_worship', quote: '先有拜码头的事，后才开的公所。' },
        { eventId: 'e_guild', quote: '公所开了之后才拜的码头；火并是公所开张前的乱子。' },
        { eventId: 'e_fight', quote: '火并完了才有人想着拜码头。' },
      ],
    },
  ];

  const events = [
    {
      id: 'e_move',
      title: '举家迁居南城',
      people: ['陈秀兰'],
      confirmed: false,
      dating: { kind: 'range', start: { year: 1926 }, end: { year: 1929 } } as const,
      sourceIds: ['s_chen'],
      note: '受访者只记得"二十年代后期"。',
    },
    {
      id: 'e_night',
      title: '筹办工人夜校',
      people: ['陈秀兰', '林文昭'],
      confirmed: false,
      dating: { kind: 'exact', date: { year: 1928, month: 9 } } as const,
      sourceIds: ['s_diary', 's_chen'],
      note: '日记只细到月份。',
    },
    {
      id: 'e_letter',
      title: '收到周明远回信',
      people: ['陈秀兰', '周明远'],
      confirmed: false,
      dating: { kind: 'order', note: '搬家之后、夜校之后' } as const,
      sourceIds: ['s_chen', 's_diary', 's_zhou'],
      note: '原信无落款日期，仅知先后与年份。',
    },
    {
      id: 'e_strike',
      title: '纱厂停工风潮',
      people: ['陈秀兰', '周明远'],
      confirmed: false,
      dating: { kind: 'exact', date: { year: 1928, month: 12, day: 3 } } as const,
      sourceIds: ['s_archive', 's_zhou'],
    },
    {
      id: 'e_factory',
      title: '陈秀兰入纺织厂做工',
      people: ['陈秀兰'],
      confirmed: false,
      dating: { kind: 'range', start: { year: 1926 }, end: { year: 1929 } } as const,
      sourceIds: ['s_diary', 's_archive'],
      note: '档案称在风潮之后，可据关系收紧。',
    },
    {
      id: 'e_worship',
      title: '码头行会拜码头',
      people: ['码头行会老人'],
      confirmed: false,
      dating: { kind: 'order', note: '年份无考' } as const,
      sourceIds: ['s_dock'],
    },
    {
      id: 'e_guild',
      title: '码头公所开张',
      people: ['码头行会老人'],
      confirmed: false,
      dating: { kind: 'order', note: '年份无考' } as const,
      sourceIds: ['s_dock'],
    },
    {
      id: 'e_fight',
      title: '码头火并',
      people: ['码头行会老人'],
      confirmed: false,
      dating: { kind: 'order', note: '年份无考' } as const,
      sourceIds: ['s_dock'],
    },
  ];

  const relations: Relation[] = [
    // —— A 组：可以前后参照收紧的关系 ——
    { id: 'r1', before: 'e_move', after: 'e_letter', sourceId: 's_chen', note: '搬家以后才收到回信' },
    { id: 'r2', before: 'e_night', after: 'e_letter', sourceId: 's_diary', note: '腊月时回信已到，夜校九月筹办' },
    { id: 'r3', before: 'e_letter', after: 'e_strike', sourceId: 's_zhou', note: '信中预风潮于将来' },
    { id: 'r4', before: 'e_strike', after: 'e_factory', sourceId: 's_archive', note: '风潮后添雇女工' },
    // —— B 组：循环矛盾 ——
    { id: 'r5', before: 'e_worship', after: 'e_guild', sourceId: 's_dock', note: '甲：先拜码头，后开公所' },
    { id: 'r6', before: 'e_guild', after: 'e_fight', sourceId: 's_dock', note: '乙：火并是公所开张前的乱子' },
    { id: 'r7', before: 'e_fight', after: 'e_worship', sourceId: 's_dock', note: '丙：火并完了才拜码头' },
  ];

  return { events, sources, relations, selectedIds: [] };
})();
