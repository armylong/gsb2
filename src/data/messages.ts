import type { LanguageCode, LanguageMeta, MessageDef, SamplePreset } from '../types';

export const LANGUAGES: LanguageMeta[] = [
  { code: 'zh-CN', label: '简体中文', englishLabel: 'Chinese', short: '中' },
  { code: 'en-US', label: 'English', englishLabel: 'English', short: 'EN' },
  { code: 'ru-RU', label: 'Русский', englishLabel: 'Russian', short: 'RU' },
];

const fallback = {
  name: {
    'zh-CN': '朋友',
    'en-US': 'friend',
    'ru-RU': 'друг',
  },
  count: {
    'zh-CN': '若干',
    'en-US': 'some',
    'ru-RU': 'несколько',
  },
  address: {
    'zh-CN': '票务窗口',
    'en-US': 'the ticket desk',
    'ru-RU': 'стойка регистрации',
  },
} satisfies Record<string, Record<LanguageCode, string>>;

export function createInitialMessages(): MessageDef[] {
  return [
    {
      id: 'booking-confirmed',
      title: '订票确认',
      blurb: '订票成功后的确认消息。正文随票数切换，姓名出现两次，地址可为空。',
      plural: true,
      placeholders: [
        {
          id: 'name',
          label: '姓名',
          required: true,
          kind: 'text',
          sampleField: 'name',
          hint: '样例中的姓名',
          fallback: fallback.name,
        },
        {
          id: 'count',
          label: '票数',
          required: true,
          kind: 'number',
          sampleField: 'count',
          hint: '样例中的数量，同时决定命中哪个复数版本',
          fallback: fallback.count,
        },
        {
          id: 'address',
          label: '补充地址',
          required: false,
          kind: 'address',
          sampleField: 'address',
          hint: '可以为空；为空时使用缺省文本',
          fallback: fallback.address,
        },
      ],
      variants: {
        'zh-CN': [
          {
            category: 'other',
            template:
              '{name}，你好！已为你预订 {count} 张票，请到（{address}）取票。祝好，{name}。',
          },
        ],
        'en-US': [
          {
            category: 'one',
            template:
              'Hi {name}, {count} ticket is booked for you. Pick it up at ({address}). Thanks, {name}.',
          },
          {
            category: 'other',
            template:
              'Hi {name}, {count} tickets are booked for you. Pick them up at ({address}). Thanks, {name}.',
          },
        ],
        'ru-RU': [
          {
            category: 'one',
            template:
              '{name}, забронирован {count} билет. Заберите его в ({address}). Спасибо, {name}.',
          },
          {
            category: 'few',
            template:
              '{name}, забронировано {count} билета. Заберите их в ({address}). Спасибо, {name}.',
          },
          {
            category: 'many',
            template:
              '{name}, забронировано {count} билетов. Заберите их в ({address}). Спасибо, {name}.',
          },
          {
            category: 'other',
            template:
              '{name}, забронировано {count} билета. Заберите их в ({address}). Спасибо, {name}.',
          },
        ],
      },
    },
    {
      id: 'event-reminder',
      title: '活动提醒',
      blurb: '开演前提醒。俄文故意缺少 few / many 版本，俄文 other 还漏掉了地址替换位。',
      plural: true,
      placeholders: [
        {
          id: 'name',
          label: '姓名',
          required: true,
          kind: 'text',
          sampleField: 'name',
          hint: '样例中的姓名',
          fallback: fallback.name,
        },
        {
          id: 'count',
          label: '剩余名额',
          required: true,
          kind: 'number',
          sampleField: 'count',
          hint: '样例中的数量，同时决定命中哪个复数版本',
          fallback: fallback.count,
        },
        {
          id: 'address',
          label: '补充地址',
          required: false,
          kind: 'address',
          sampleField: 'address',
          hint: '可以为空；为空时使用缺省文本',
          fallback: fallback.address,
        },
      ],
      variants: {
        'zh-CN': [
          {
            category: 'other',
            template: '{name}，活动还剩 {count} 个名额，集合地点在（{address}）。',
          },
        ],
        'en-US': [
          {
            category: 'one',
            template: '{name}, there is 1 spot left. Meet us at ({address}).',
          },
          {
            category: 'other',
            template: '{name}, there are {count} spots left. Meet us at ({address}).',
          },
        ],
        'ru-RU': [
          {
            category: 'one',
            template: '{name}, осталось {count} место. Сбор в ({address}).',
          },
          {
            category: 'other',
            template: '{name}, осталось {count} места. Сбор у входа.',
          },
        ],
      },
    },
    {
      id: 'refund-progress',
      title: '退款进度',
      blurb: '退款到账说明。新版正文里数量出现两次；简中本地稿漏了姓名替换位。',
      plural: true,
      placeholders: [
        {
          id: 'name',
          label: '姓名',
          required: true,
          kind: 'text',
          sampleField: 'name',
          hint: '样例中的姓名',
          fallback: fallback.name,
        },
        {
          id: 'count',
          label: '天数 / 件数',
          required: true,
          kind: 'number',
          sampleField: 'count',
          hint: '样例中的数量，同时决定命中哪个复数版本',
          fallback: fallback.count,
        },
        {
          id: 'address',
          label: '补充地址',
          required: false,
          kind: 'address',
          sampleField: 'address',
          hint: '可以为空；为空时使用缺省文本',
          fallback: fallback.address,
        },
      ],
      variants: {
        'zh-CN': [
          {
            category: 'other',
            template: '退款进度：{count} 个工作日内到账，请留意（{address}）的通知。',
          },
        ],
        'en-US': [
          {
            category: 'one',
            template:
              "{name}, your refund for {count} item will arrive within {count} business day. We'll notify you at ({address}).",
          },
          {
            category: 'other',
            template:
              "{name}, your refund for {count} items will arrive within {count} business days. We'll notify you at ({address}).",
          },
        ],
        'ru-RU': [
          {
            category: 'one',
            template:
              '{name}, возврат за {count} товар придёт в течение {count} рабочего дня. Мы сообщим на ({address}).',
          },
          {
            category: 'few',
            template:
              '{name}, возврат за {count} товара придёт в течение {count} рабочих дней. Мы сообщим на ({address}).',
          },
          {
            category: 'many',
            template:
              '{name}, возврат за {count} товаров придёт в течение {count} рабочих дней. Мы сообщим на ({address}).',
          },
          {
            category: 'other',
            template:
              '{name}, возврат за {count} товара придёт в течение {count} рабочих дней. Мы сообщим на ({address}).',
          },
        ],
      },
    },
    {
      id: 'venue-change',
      title: '场地变更',
      blurb: '不随数量切换的短消息。俄文把 {address} 写成了 {venue}（可自动改名），英文同一版里已经含 {address}（需人工确认）。',
      plural: false,
      placeholders: [
        {
          id: 'name',
          label: '姓名',
          required: true,
          kind: 'text',
          sampleField: 'name',
          hint: '样例中的姓名',
          fallback: fallback.name,
        },
        {
          id: 'address',
          label: '补充地址',
          required: false,
          kind: 'address',
          sampleField: 'address',
          hint: '可以为空；为空时使用缺省文本',
          fallback: fallback.address,
        },
      ],
      variants: {
        'zh-CN': [
          {
            category: 'other',
            template: '{name}，场地已改到（{address}），请按新地址前往。',
          },
        ],
        'en-US': [
          {
            category: 'other',
            template:
              '{name}, the venue has moved to ({venue}). Backup pickup point: ({address}).',
          },
        ],
        'ru-RU': [
          {
            category: 'other',
            template:
              '{name}, место сбора изменилось: ({venue}). Пожалуйста, используйте новый адрес.',
          },
        ],
      },
    },
  ];
}

export const SAMPLE_PRESETS: SamplePreset[] = [
  {
    id: 'standard',
    label: '常规',
    note: '常规姓名、两位数的票数和可用地址。',
    values: { name: '张伟', count: 2, address: '东门取票处' },
  },
  {
    id: 'long-name',
    label: '长姓名',
    note: '超长姓名 + 长地址，检查排版与重复替换位。',
    values: {
      name: '欧阳娜娜·阿卜杜拉赫曼·冯·霍亨索伦·施密特',
      count: 3,
      address: '西区三号门自助取票厅（二层扶梯右手边）',
    },
  },
  {
    id: 'count-one',
    label: '数量 1',
    note: '英文 one、俄文 one 会命中。',
    values: { name: '李雷', count: 1, address: '南门服务台' },
  },
  {
    id: 'count-zero',
    label: '数量 0',
    note: '数量边界：0 在俄文中是 many。',
    values: { name: '韩梅梅', count: 0, address: '北门团体窗口' },
  },
  {
    id: 'count-twenty-one',
    label: '数量 21',
    note: '数量边界：21 在俄文中是 one，但 11 是 many。',
    values: { name: '王芳', count: 21, address: '北门团体窗口' },
  },
  {
    id: 'missing-address',
    label: '漏地址',
    note: '补充地址为空，预览应显示缺省文本并解释原因。',
    values: { name: '陈晨', count: 4, address: '' },
  },
];
