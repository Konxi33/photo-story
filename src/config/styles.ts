// src/config/styles.ts
// AI 文案风格目录：标题命名法 / 叙事风格 / 字数档位。
// 改这里的 hint 就会改变生成结果，不需要动 prompts.ts 的主结构。
//
// 0.7.5：hint 从「一句话形容词」改成「写法的具体动作 + 两个例子」。
// 之前写「有画面感的物象标题」，模型只能理解成「加形容词」；
// 写成「从画面角落挑一件不起眼的东西，只写它和它周围」，它才会真的去指物。
//
// 0.8.1（本次）：六种写法整体换成**国际摄影赛事/画册里真实存在的命名法**。
// 上一版六种（文学意象 / 四字凝练 / 诗性对仗 / 电影片名 / 朴素纪实 / 隐喻象征）
// 不管选哪种，模型交出来的都是同一种东西——4–10 字的描述性短句
// （「光只到了半条街」「刚拧干的抹布」）。单看一句还行，一批照片排在一起
// 就像同一个模子倒出来的，正是用户说的「人机、好普通」。
//
// 0.9.0（本次）：十种收成五种。用户说「可以选择的标题生成手法太多了，我感觉都很死，
// 直接浓缩精简一些」。十种里有五种（单词 / 引语 / 专名 / 地名与时刻 / 尺度）
// 在模型手里都塌成同一种东西：一个不带处境的名词短语，选哪个都差不多。
// 现在只留**句法形状互不重叠**的五种：
//   scene    地点与时刻   「青石桥，清晨五点」「1978，汉口」     —— 默认
//   state    处境         「绝望」「日间沉睡者」「最后一班」
//   relation 关系与对立   「乳汁与肌肉」「看与被看」
//   moment   动作临界点   「离开栖息处」「最后一盏熄灭」
//   symbol   无题·编号    「无题 No.07」
// 旧的十个 id 不删，只做映射（normalizeTitleStyle）：老项目里存的 'literary'、'plain'
// 读出来照样能用，不会因为升级而回落成默认值。
//
// 0.8.1 的参考（都来自公开的赛事获奖名录与画册目录）：
// · 单词：Sony 2024 获奖作 "Moonrise Sprites over Storr" 之外，大量入围作只有一个词
//   （"Love" 获 IPA，中文赛事同样常见《视界》《盐》）。
// · 无题 / 编号："Untitled No.7"、"Study 12"、系列里的「之三」，把解释权交出去。
// · 地名与时刻："Havana, 1998"、中文的「北岸，十一月」——地点加时间刻度，不带形容。
// · 专名："Spiralkampagnen"（丹麦强制节育案的档案名）、「香豌豆—友谊」，一个名字不加解释。
// · 引语："Mala tempora currunt"（IPA 获奖作，拉丁谚语），中文里借半句诗或招牌上的字。
// · 并置：「亮着的店，关着的门」——两样东西并排，关系不点破。
// 这六种都是「短、不解释、可核对」，而且彼此的语感差得很远，一批照片混排也不会像一个模子。

import type { NarrativeStyle, StoryLength, TitleRange, TitleStyle } from '@/types/domain';

export interface StyleOption<T extends string> {
  id: T;
  label: string;
  /** 写进提示词的具体要求 */
  hint: string;
  /** UI 上的一句话说明 */
  note: string;
}

/**
 * 从 hint 末尾的「例：「盐」「守夜人」」里取出示例，给界面直接用。
 * 不单独存一份 examples 数组：提示词和界面共用一个来源，改了 hint 就不会两边不同步。
 */
export function styleExamples(style: StyleOption<string>): string[] {
  const tail = /例：(.+)$/s.exec(style.hint);
  if (!tail?.[1]) return [];
  return [...tail[1].matchAll(/「([^」]+)」/g)].map((m) => m[1]!);
}

export const TITLE_STYLES: StyleOption<TitleStyle>[] = [
  // 0.9.0：五种写法，句法形状互相不重叠。一批照片只用一种，
  // 所以这五种之间的差别必须大到「一眼能看出换了一本画册」。
  {
    id: 'scene',
    label: '就地命名',
    hint: '给画面里最具体的那一件东西、那一个位置、或那一格时间起个名字：只起名，不套格式。'
      + '可以是一个物件（空椅子、雨棚、饭盒），一个位置（渡口、七楼、桥下），一个时刻（十一点、霜降、末班），'
      + '也可以是位置加一个词——但**不许每张都用「地点，时刻」这个结构**，那是档案编号，不是作品名。'
      + '例：「空椅子」「渡口」「末班」「雨棚」「1978，汉口」',
    note: '就地起名，不套公式',
  },
  {
    id: 'state',
    label: '处境',
    hint: '写这个人（或这群人、这件东西）此刻的处境，用名词短语收尾，不写谓语、不写画面清单：等、困、守、缺席、无处可去。'
      + '状态必须落在一个具体的人或物上，不许写成抽象名词。例：「绝望」「日间沉睡者」「最后一班」「在等一场雨」「无处可去」',
    note: '写处境，不写画面清单',
  },
  {
    id: 'relation',
    label: '关系',
    hint: '把画面里两件事的关系摆出来：对立、互相依存、一方看着另一方、旧的压着新的。'
      + '两边都必须具体，用「与」「和」连起来，关系不点破、不加解释。例：「乳汁与肌肉」「看与被看」「旧墙与新灯」「椅子与雨」「垃圾与牛背」',
    note: '两件事并排，张力自己出来',
  },
  {
    id: 'moment',
    label: '临界点',
    hint: '停在动作刚要发生、或刚刚发生的那一格：短动宾，不写动作做完之后，也不写结果。'
      + '要有动词，但只取一瞬——脚刚离地、灯刚灭、车刚停住。例：「离开栖息处」「夜间穿越」「最后一盏熄灭」「进站前三十秒」「刚熄火」',
    note: '写那一瞬间，不写结果',
  },
  {
    id: 'symbol',
    label: '无题 / 编号',
    hint: '把判断权交给看的人：只写编号，不加副题、不解释、不描述画面。编号用阿拉伯数字，可以带「No.」与空格。'
      + '例：「无题 No.07」「无题 No.12」「习作 03」「未命名 05」「无题 No.21」',
    note: '不给解释，只给编号',
  },
];

export const NARRATIVE_STYLES: StyleOption<NarrativeStyle>[] = [
  {
    id: 'essay',
    label: '照片随笔',
    hint: '从一个局部细节起笔，第二句换到稍远处的一件东西，第三句回到身上或手边；结尾停在物上，不总结。',
    note: '默认，克制有细节',
  },
  {
    id: 'documentary',
    label: '冷静纪实',
    hint: '只写看见的与能推断的，几乎不用形容词，不写内心活动。句子短，多用句号，像现场笔记：位置、数量、动作、时间。',
    note: '零抒情，接近田野笔记',
  },
  {
    id: 'prose-poem',
    label: '散文诗',
    hint: '有意象也有停顿，允许一句话里只放一个名词或一个动作；节奏靠长短句交替，而不是靠形容词堆。',
    note: '意象与节奏更强',
  },
  {
    id: 'diary',
    label: '日记体',
    hint: '第一人称，带当天的时间与场合痕迹，允许犹豫、改口、事后补充；语气私密，像写给自己看的备忘。',
    note: '像自己写给自己的字',
  },
  {
    id: 'terse',
    label: '短句硬朗',
    hint: '通篇短句，句号收尾，不连接、不解释，靠并置产生意义。全篇不许出现「因为」「所以」「于是」。',
    note: '冷硬，留白大',
  },
];

/**
 * 叙事风格的可数动作（v18）。
 *
 * 为什么单独加这张表：v17 的 buildStyleBlock 里，narrativeStyle 只贡献一行
 * 「叙事风格：冷静纪实 —— <hint>」，而 hint 说的是气质（「几乎不用形容词」
 * 「像现场笔记」）。气质没法验收，模型照旧写成通用散文，随后被后面二十条
 * 结构硬指标淹没 —— 也就是说这个选项此前**看起来生效、实际没生效**。
 *
 * 这里给每种风格配一条数得出来的动作：句数、能不能出现某个词、
 * 必须出现哪种成分。数得出来，模型才不敢糊过去，本地也才有希望校验。
 */
export const NARRATIVE_ACTIONS: Record<NarrativeStyle, string> = {
  essay: '句数三到五句；第一句必须是画面里的一处细节（不许是对照片的判断），最后一句停在物上。',
  documentary: '句数四到六句；全篇不许出现「我」「我们」「仿佛」「似乎」；至少要有一处数量和一处位置。',
  'prose-poem': '句数三到六句，且必须有一句不超过八字；比喻最多一处，不许用「仿佛 / 似乎 / 宛如 / 犹如」。',
  diary: '句数三到五句；必须出现一个钟点或一个日期（「五点四十」「第二天」都算），允许出现一次「我」。',
  terse: '句数三到五句；最长一句不许超过二十字；不许出现「因为」「所以」「于是」「而」「但」。',
};

export interface LengthOption {
  id: StoryLength;
  label: string;
  min: number;
  max: number;
}

export const STORY_LENGTHS: LengthOption[] = [
  { id: 'short', label: '短（80–120 字）', min: 80, max: 120 },
  { id: 'medium', label: '中（120–200 字）', min: 120, max: 200 },
  { id: 'long', label: '长（200–300 字）', min: 200, max: 300 },
];

/**
 * 标题里高发的空泛词，提示词会明确要求避开。
 * 0.7.5 扩表：模型爱在标题末尾挂一个抽象名词凑长度（「……之间」「……之美」「……的温柔」），
 * 这类词不点名，光说「别抽象」它照样写。
 * 0.8.1 再扩：加了赛事图注里几乎不出现的「抒情名词」与「摄影腔形容词」——
 * 它们正是「像 AI 写的」的第一信号（「静谧的光影」「治愈的瞬间」「电影感的黄昏」）。
 */
export const TITLE_BANNED_WORDS = [
  '时光',
  '岁月',
  '静好',
  '温暖',
  '美好',
  '遇见',
  '回忆',
  '流年',
  '光影',
  '刹那',
  '温柔',
  '治愈',
  '小确幸',
  '人间烟火',
  '之间',
  '之美',
  '诗意',
  '远方',
  '答案',
  '告别',
  '告白',
  '相遇',
  '故事',
  '画面',
  '风景',
  '瞬间',
  '情绪',
  '氛围',
  '氛围感',
  '电影感',
  '高级感',
  '静谧',
  '治愈系',
  '孤独',
  '喧嚣',
  '斑驳',
  '缱绻',
  '呢喃',
  '浅吟',
  '诗意地',
  '痕迹',
  '呼吸',
  '余温',
  '轮廓',
  '絮语',
  '光阴',
  '记忆',
  '日常',
  '瞬息',
  '视界',
  '秘语',
  '叙事',
  '质感',
  // 0.9.0：重建标签串与烂标题时模型最爱用的几个泛词（用户那本里「城市的呼吸」「人间烟火」一大堆）
  '一座城',
  '城市',
  '城市里',
  '世界',
  '人间',
  '生活',
  '平凡',
  '打工人',
  '烟火气',
  '故事感',
];

/**
 * 好标题的语感参考（给模型做参照，避免只给抽象要求）。
 * 0.9.0：跟着五种写法重写，每类四条，都是**参照**，提示词里明确说了不许照抄。
 * 不收「香豌豆—友谊」这类带破折号的：上一版就是它把模型带进「X—Y」模板的。
 */
export const TITLE_EXAMPLES = [
  // 就地命名
  '空椅子',
  '渡口',
  '末班',
  '1978，汉口',
  // 处境
  '绝望',
  '日间沉睡者',
  '最后一班',
  '在等一场雨',
  // 关系
  '乳汁与肌肉',
  '看与被看',
  '旧墙与新灯',
  '椅子与雨',
  // 临界点
  '离开栖息处',
  '最后一盏熄灭',
  '进站前三十秒',
  '夜间穿越',
  // 无题 / 编号
  '无题 No.07',
  '无题 No.12',
  '习作 03',
  '未命名 05',
];

export const DEFAULT_TITLE_STYLE: TitleStyle = 'scene';
export const DEFAULT_NARRATIVE_STYLE: NarrativeStyle = 'essay';
export const DEFAULT_STORY_LENGTH: StoryLength = 'medium';

/**
 * 标题字数范围（0.8.2 补丁）。
 *
 * 为什么要有：赛事命名法里的好标题长度差得很远——「盐」1 字，「无题 No.04」8 字，
 * 「道路中隐藏的秘密」9 字，《视界》2 字。固定一个上限会把其中的一半截坏。
 * 所以给四个预设 + 自定义，默认「短（2–8 字）」覆盖大多数画册目录。
 *
 * max 在清洗层是硬约束（超了必截），min 只交给模型要求（一个词的写法不该被硬撑长）。
 */
export interface TitleRangeOption {
  id: 'tiny' | 'short' | 'medium' | 'long';
  label: string;
  min: number;
  max: number;
}

export const TITLE_RANGES: TitleRangeOption[] = [
  { id: 'tiny', label: '1–4 字（一个词）', min: 1, max: 4 },
  { id: 'short', label: '2–8 字', min: 2, max: 8 },
  { id: 'medium', label: '4–12 字', min: 4, max: 12 },
  { id: 'long', label: '6–18 字', min: 6, max: 18 },
];

export const DEFAULT_TITLE_RANGE: TitleRange = { min: 2, max: 8 };

/** 把界面上的任意输入收进合法区间：1–24、min ≤ max、整数 */
export function clampTitleRange(range?: Partial<TitleRange> | null): TitleRange {
  const toInt = (v: unknown, fallback: number): number => {
    const n = typeof v === 'number' ? Math.round(v) : Number.parseInt(String(v ?? ''), 10);
    return Number.isFinite(n) ? n : fallback;
  };
  const min = Math.min(24, Math.max(1, toInt(range?.min, DEFAULT_TITLE_RANGE.min)));
  const max = Math.min(24, Math.max(min, toInt(range?.max, Math.max(min, DEFAULT_TITLE_RANGE.max))));
  return { min, max };
}

/** 界面用一句话说清当前范围（「2–8 字」） */
export function titleRangeLabel(range?: Partial<TitleRange> | null): string {
  const r = clampTitleRange(range);
  return r.min === r.max ? `${r.min} 字` : `${r.min}–${r.max} 字`;
}

/**
 * 旧 id → 新 id 的迁移表（0.9.0 十种收成五种）。
 *
 * 为什么要映射而不是直接删：项目文件、localStorage 里存着 'literary' / 'plain' 这种旧字符串，
 * 删了以后老项目一打开就落回默认值，用户会以为自己选的风格被吞了。
 * 映射规则是按「句法形状」就近归并，不是按字面：
 *   plain（地名与时刻）+ cinematic（专名）+ concise（单词）→ scene（地点与时刻）
 *   poetic（并置） + scale（尺度翻转）                    → relation（关系与对立）
 *   literary（引语）                                      → state（处境）
 *   moment / symbol 原样保留
 */
const LEGACY_TITLE_STYLE: Record<string, TitleStyle> = {
  // 现行五种：写成表里的恒等项，normalize 就不用先判断「是不是新的」
  scene: 'scene',
  state: 'state',
  relation: 'relation',
  moment: 'moment',
  symbol: 'symbol',
  // 0.8.1–0.8.6 的十种
  plain: 'scene',
  cinematic: 'scene',
  concise: 'scene',
  poetic: 'relation',
  scale: 'relation',
  literary: 'state',
  // 0.7.x 及更早的中文取值（导出/备份里可能还留着）
  文学意象: 'state',
  四字凝练: 'scene',
  诗性对仗: 'relation',
  电影片名: 'scene',
  朴素纪实: 'scene',
  隐喻象征: 'relation',
};

/**
 * 把任意来源的 titleStyle 值收成一个合法的 TitleStyle。
 * 认不出来的（空串、undefined、乱七八糟）一律回落 DEFAULT_TITLE_STYLE。
 */
export function normalizeTitleStyle(value: string | undefined | null): TitleStyle {
  const key = (value ?? '').trim();
  if (!key) return DEFAULT_TITLE_STYLE;
  return LEGACY_TITLE_STYLE[key] ?? LEGACY_TITLE_STYLE[key.toLowerCase()] ?? DEFAULT_TITLE_STYLE;
}

export const getTitleStyle = (id?: string): StyleOption<TitleStyle> => {
  const normalized = normalizeTitleStyle(id);
  return TITLE_STYLES.find((s) => s.id === normalized) ?? TITLE_STYLES[0]!;
};

export const getNarrativeStyle = (id?: NarrativeStyle): StyleOption<NarrativeStyle> =>
  NARRATIVE_STYLES.find((s) => s.id === id) ?? NARRATIVE_STYLES[0]!;

export const getStoryLength = (id?: StoryLength): LengthOption =>
  STORY_LENGTHS.find((s) => s.id === id) ?? STORY_LENGTHS[1]!;
