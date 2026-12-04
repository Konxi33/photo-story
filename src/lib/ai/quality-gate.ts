// src/lib/ai/quality-gate.ts
// 0.9.1：生成后的本地自检（quality gate）。
//
// 为什么要有这一层：提示词（v16）已经把「别写成什么样」写得很细，但模型仍然会漏 ——
// 真机复跑里反复出现的是同一批毛病：标题落回「物件名 + 状态」的模板、故事三段式
// （描述画面 → 抒情 → 升华）、整批十张都用同一种起笔。指望 prompt 一次到位不现实，
// 所以这里补一层**纯函数判定**：不改模型输出，只把「哪里不合格、该改成什么样」说清楚，
// 让界面能给提示、让批量流程能报数、让测试能钉住。
//
// 设计约束（与 0.8.x 的教训一致）：
// · 纯函数、无副作用、不读全局状态；同样的输入永远得到同样的 issue 列表。
// · 只判定，不改写正文。唯一会「动手」的是 repairTitle / repairStory：前者只在标题
//   已经命中模板 / 序列号 / 道具标签 / 超长这类硬问题时，才用既有 refineTitle 换一个写法；
//   后者只做「整句删掉」（结尾升华句、整句器材与拍摄过程），不新增一个字。
//   两者改完都再自检一次 —— 没有严格变得更好就退回原文，绝不把正文改得更糟。
// · 判据尽量复用既有实现（title-doctor 的模板判定、polish 的构图/拍摄过程判定），
//   避免这里和收尾层各写一套、迟早不同步。

import {
  SHAPE_REPEAT_LIMIT,
  TITLE_SHAPE_LABELS,
  commaTemplateCount,
  countTitleShapes,
  dashTemplateShare,
  looksLikeCommaTemplate,
  looksLikeDashTemplate,
  looksLikeSerial,
  looksLikeTagSoup,
  refineTitle,
  shapeOf,
  type TitleShape,
} from '@/lib/ai/title-doctor';
import { isCompositionOpening, isNearDuplicate, isPhotoProcess, isPropLabelTitle } from '@/lib/ai/polish';
import { detectSituationFailures } from '@/lib/ai/situation';
import { clampTitleRange } from '@/config/styles';
import type { TitleStyle } from '@/types/domain';

/* ------------------------------- 类型 ------------------------------- */

export type AuditSeverity = 'error' | 'warn' | 'info';

export type AuditCode =
  // 标题
  | 'TITLE_TEMPLATE_DASH'
  | 'TITLE_TEMPLATE_COMMA'
  | 'TITLE_TAG_SOUP'
  | 'TITLE_SERIAL'
  | 'TITLE_PROP_LABEL'
  | 'TITLE_DUPLICATE'
  | 'TITLE_TOO_LONG'
  | 'TITLE_TOO_SHORT'
  // 故事
  | 'STORY_TIME_OPENING'
  | 'STORY_BOILERPLATE_OPENING'
  | 'STORY_COMPOSITION_OPENING'
  | 'STORY_COMPOSITION_TALK'
  | 'STORY_EQUIPMENT'
  | 'STORY_PHOTO_PROCESS'
  | 'STORY_METAPHOR'
  | 'STORY_FLAT_RHYTHM'
  | 'STORY_NO_SHORT_SENTENCE'
  | 'STORY_CLICHE_ENDING'
  | 'STORY_PUNCT_TONE'
  | 'STORY_TOO_SHORT'
  // 故事 · 局面（v17：先判局面再落笔，判错的典型形态）
  | 'STORY_ANTICIPATION'
  | 'STORY_LISTING'
  | 'STORY_OFF_CANVAS'
  | 'STORY_CAUSAL_TELL'
  | 'STORY_PLACE_STATE_OPENING'
  | 'STORY_ABSTRACT_NOUN'
  // 评分与文案的一致性（v17）
  | 'COPY_SCORE_TONE_MISMATCH'
  | 'COPY_SCORE_PRAISE_ON_LOW'
  | 'COPY_SCORE_ADVICE_ON_HIGH'
  // 整批
  | 'BATCH_TITLE_SHAPE_REPEAT'
  | 'BATCH_TITLE_DASH_BUDGET'
  | 'BATCH_TITLE_COMMA_BUDGET'
  | 'BATCH_TITLE_SHORT_OVERFLOW'
  | 'BATCH_TITLE_NEAR_DUPLICATE'
  | 'BATCH_OPENING_REPEAT'
  | 'BATCH_OPENING_TIME_OVERFLOW'
  | 'BATCH_RHYTHM_UNIFORM';

/**
 * 一条自检结论。
 * code 给程序分支（测试与界面按 code 判定），message 说「哪里不对」，
 * suggestion 必须是**能直接照做**的一句话，不许写「再多打磨一下」这种空话。
 */
export interface AuditIssue {
  code: AuditCode;
  severity: AuditSeverity;
  message: string;
  suggestion: string;
  /** 命中的原文片段（标题，或具体那一句），界面可以据此高亮 */
  excerpt?: string;
}

export interface TitleAuditOptions {
  /** 用户设定的标题字数范围（缺省走 clampTitleRange 的默认 2–8） */
  titleRange?: { min: number; max: number } | null;
  /** 同一批已经用掉的标题，用来判重与近义改写 */
  existingTitles?: string[];
  titleStyle?: TitleStyle;
}

export interface StoryAuditOptions {
  /** 故事字数下限：低于它就提一句（上限由 story-length 收口，不在这里判） */
  minChars?: number;
}

export interface BatchPhotoCopy {
  title: string;
  story: string;
  id?: string;
}

export interface BatchAuditOptions extends TitleAuditOptions {
  /** 允许「时间开头」的比例，默认三分之一 */
  timeOpeningRatio?: number;
}

/** 自检汇总：给界面显示一行「3 处需要改」用 */
export interface AuditSummary {
  issues: AuditIssue[];
  errors: number;
  warnings: number;
  /** 0–100：每个 error 扣 12、每个 warn 扣 4 */
  score: number;
  /** 没有 error 才算可交付 */
  ok: boolean;
}

/* ------------------------------ 工具 ------------------------------ */

const SEVERITY_WEIGHT: Record<AuditSeverity, number> = { error: 12, warn: 4, info: 0 };

/** 中文按字计数（与 story-length / title-doctor 同一口径：去空白后按码点算） */
function charCount(text: string): number {
  return Array.from(text.replace(/\s+/g, '')).length;
}

/** 按整句切分，保留句末标点 */
function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？…])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function issue(
  code: AuditCode,
  severity: AuditSeverity,
  message: string,
  suggestion: string,
  excerpt?: string,
): AuditIssue {
  const base: AuditIssue = { code, severity, message, suggestion };
  return excerpt === undefined ? base : { ...base, excerpt };
}

/* ------------------------------ 标题 ------------------------------ */

/**
 * 标题自检。判定顺序从「硬伤」到「口味」，error 一律是「不能就这么交」的：
 * 模板、车牌/型号、道具标签、与同批撞车、超字数。
 */
export function auditTitle(title: string, options: TitleAuditOptions = {}): AuditIssue[] {
  const raw = title.trim();
  const issues: AuditIssue[] = [];
  const used = (options.existingTitles ?? []).map((t) => t.trim()).filter(Boolean);

  if (!raw) {
    return [issue('TITLE_TOO_SHORT', 'error', '标题是空的', '给这帧的局面起一个两到八个字的名字')];
  }

  // 1) 破折号模板：地名—名词，是目录索引不是作品名
  if (looksLikeDashTemplate(raw)) {
    issues.push(
      issue(
        'TITLE_TEMPLATE_DASH',
        'error',
        `「${raw}」是「地名—名词」的目录索引模板，换一张照片也成立`,
        '删掉破折号只留一边（「江心两墩」），或改成并置（「旧墙与新灯」）',
        raw,
      ),
    );
  }

  // 2) 「A，B」两段式
  if (looksLikeCommaTemplate(raw)) {
    issues.push(
      issue(
        'TITLE_TEMPLATE_COMMA',
        'warn',
        `「${raw}」是「地点，时刻」两段式，整批用多了像档案标签`,
        '整本最多两张；这一张改成单点命名（一个位置、一件东西或一个时刻）',
        raw,
      ),
    );
  }

  // 3) 标签汤：三个以上短词拼起来
  if (looksLikeTagSoup(raw)) {
    issues.push(
      issue(
        'TITLE_TAG_SOUP',
        'error',
        `「${raw}」是把标签词串起来的搜索关键词，不是名字`,
        '只留一个词，或换成一处只有这张照片才有的限定',
        raw,
      ),
    );
  }

  // 4) 车牌 / 型号 / 参数 / 文件名
  if (looksLikeSerial(raw)) {
    issues.push(
      issue(
        'TITLE_SERIAL',
        'error',
        `「${raw}」是车牌、型号、参数或文件名，不能当作品名`,
        '编号只写「无题 No.07」这种；其余换成画面里的东西或局面',
        raw,
      ),
    );
  }

  // 5) 道具标签：「蓝牌的车」「副驾驶的玩偶」——只说了画面里有什么，没给局面
  if (isPropLabelTitle(raw) && !QUANTIFIED_TITLE.test(raw)) {
    issues.push(
      issue(
        'TITLE_PROP_LABEL',
        'error',
        `「${raw}」是道具标签：只说了画面里有什么，没有局面`,
        '换成处境（「未熄」）、关系（「椅子与雨」）或带限定的具体名（「雨里那个车位」）',
        raw,
      ),
    );
  }

  // 6) 与同批已用标题重复或近义改写
  const dup = used.find((t) => isNearDuplicate(t, raw));
  if (dup) {
    issues.push(
      issue(
        'TITLE_DUPLICATE',
        'error',
        `「${raw}」与同批的「${dup}」重复或过于近似`,
        '换一个局面，别只加「一把」「那张」这类量词',
        raw,
      ),
    );
  }

  // 7) 字数区间
  const range = clampTitleRange(options.titleRange ?? undefined);
  const len = charCount(raw);
  if (len > range.max) {
    issues.push(
      issue(
        'TITLE_TOO_LONG',
        'error',
        `标题 ${String(len)} 字，超过上限 ${String(range.max)} 字`,
        '砍掉修饰，只留那个具体物或那个处境',
        raw,
      ),
    );
  } else if (len < range.min) {
    issues.push(
      issue(
        'TITLE_TOO_SHORT',
        'warn',
        `标题 ${String(len)} 字，低于下限 ${String(range.min)} 字`,
        '补一个限定（位置、数量、时刻），不要靠形容词凑字',
        raw,
      ),
    );
  }

  return issues;
}

/* ------------------------------ 故事 ------------------------------ */

/** 「清晨五点，」这类时间起笔 */
const TIME_OPENING =
  /^(?:凌晨|清晨|清早|早晨|早上|一早|上午|中午|正午|午后|下午|傍晚|入夜|夜里|夜晚|深夜|午夜|半夜|天亮|天刚亮|天还没亮|天快黑|天黑|黄昏|日落|日出|雪后|雨后|雪停|雨停|散场后|收工后)[，、,]?/;

const CLOCK_OPENING =
  /^(?:[0-9０-９]{1,2}|[一二三四五六七八九十两零〇]{1,3})点(?:半|整|多|过|[0-9０-９一二三四五六七八九十]{1,2}分)?[，、,]?/;

const YEAR_OPENING = /^(?:19|20)\d{2}年/;

/** 「这张照片里 / 画面中」这类报幕词起笔 */
const BOILERPLATE_OPENING = /^(?:在)?(?:这张照片|这张作品|照片|画面)(?:里|中|上|内)[，,、]?/;

/** 构图点评腔：出现这些词就不是在写照片，是在写摄影课作业 */
const COMPOSITION_TALK =
  /(构图|对角线|三分法|黄金分割|引导线|景深|画面中央|画面中心|占据画面|充满画面|视觉重心|视线引导)/;

/** 器材与参数：正文里出现就是越界（参数有独立字段） */
const EQUIPMENT_TALK =
  /(\d{1,3}\s*mm|f\s*\/\s*\d+(?:\.\d+)?|\bISO\s*\d+|\d+\s*\/\s*\d{2,4}\s*s|光圈|快门速度|感光度|等效焦距|全画幅|半画幅|中画幅)/i;

/** 软比喻词：一出现整段就软 */
const SOFT_METAPHOR = /(仿佛|似乎|宛如|犹如)/;

/** 升华套话：结尾落到这些词上，就是替照片总结了 */
const CLICHE_ENDING =
  /(这一刻|在这一瞬间|在此刻|定格|凝固|时间仿佛|仿佛时间|岁月|时光|一切都|这就是生活|生活的意义|值得被记住|无声地诉说|诉说着|见证了)/;

/** 感叹号与省略号：图注不用这两样 */
const PUNCT_TONE = /([！!]|…{2,}|\.{3,})/;

/**
 * 标题里已经带了数量限定（「两堵墙」「一把空椅」「三盏灯」）。
 * 这类不算道具标签：命名法允许「一个具体名词挂一个限定词」，
 * 《两堵墙》本身就是获奖作品，《一把空椅》的问题在「重复」而不在「标签」，
 * 所以这里把两者分开判，避免误伤。
 */
const QUANTIFIED_TITLE = /^[一二两三四五六七八九十几][个把堵只条张盏片块根扇棵株辆台部架对双串束]/;

/** 第一句是不是「时间 + 场景」起笔 */
export function opensWithTime(story: string): boolean {
  const first = splitSentences(story)[0] ?? '';
  if (!first) return false;
  return TIME_OPENING.test(first) || CLOCK_OPENING.test(first) || YEAR_OPENING.test(first);
}

/** 第一句是不是报幕词起笔（「这张照片里…」） */
export function opensWithBoilerplate(story: string): boolean {
  const first = splitSentences(story)[0] ?? '';
  return BOILERPLATE_OPENING.test(first);
}

/**
 * 故事自检。覆盖的都是「用户一眼看出是机器写的」那一类：
 * 起笔、构图腔、器材参数、软比喻、句子全部一样长、结尾升华。
 */
export function auditStory(story: string, options: StoryAuditOptions = {}): AuditIssue[] {
  const text = story.trim();
  if (!text) {
    return [issue('STORY_TOO_SHORT', 'error', '故事是空的', '写两到四句，落到画面里能指认的东西上')];
  }

  const issues: AuditIssue[] = [];
  const sentences = splitSentences(text);
  const first = sentences[0] ?? '';

  // 1) 起笔：时间 / 报幕词 / 构图分析
  if (opensWithTime(text)) {
    issues.push(
      issue(
        'STORY_TIME_OPENING',
        'warn',
        `以时间起笔（「${first}」），整批都这样读起来像流水账`,
        '换成一件东西、一个正在发生的动作，或一处别人留下的痕迹起笔',
        first,
      ),
    );
  }
  if (opensWithBoilerplate(text)) {
    issues.push(
      issue(
        'STORY_BOILERPLATE_OPENING',
        'error',
        `以报幕词起笔（「${first}」），是在介绍照片而不是写照片`,
        '删掉「这张照片里」「画面中」，直接从画面里第一件东西写起',
        first,
      ),
    );
  }
  if (isCompositionOpening(first)) {
    issues.push(
      issue(
        'STORY_COMPOSITION_OPENING',
        'error',
        `第一句在讲构图（「${first}」），这是摄影点评不是写作`,
        '删掉方位与线条，改写成那个位置上具体有什么',
        first,
      ),
    );
  }

  // 2) 通篇构图腔（起笔那句已经单独报过，这里只看其余句子）
  const compSentence = sentences.find((s, i) => i > 0 && COMPOSITION_TALK.test(s));
  if (compSentence) {
    issues.push(
      issue(
        'STORY_COMPOSITION_TALK',
        'warn',
        `正文里有构图分析词（「${compSentence}」）`,
        '把「对角线上」「引导线」换成「左边那根杆子」「前面那张桌子」这种具体说法',
        compSentence,
      ),
    );
  }

  // 3) 器材参数
  const equip = sentences.find((s) => EQUIPMENT_TALK.test(s));
  if (equip) {
    issues.push(
      issue(
        'STORY_EQUIPMENT',
        'error',
        `正文里写了器材或参数（「${equip}」），那是参数栏的事`,
        '整句删掉，或换成画面上看得见的后果（「背景糊成一片」）',
        equip,
      ),
    );
  }

  // 4) 拍摄过程
  const shoot = sentences.find((s) => isPhotoProcess(s));
  if (shoot) {
    issues.push(
      issue(
        'STORY_PHOTO_PROCESS',
        'error',
        `写了拍摄过程（「${shoot}」），读者要的是画面，不是你跑了什么位`,
        '整句删掉；要写「等」就写被等的那个东西本身',
        shoot,
      ),
    );
  }

  // 5) 软比喻词 / 比喻过多
  const soft = sentences.find((s) => SOFT_METAPHOR.test(s));
  if (soft) {
    issues.push(
      issue(
        'STORY_METAPHOR',
        'error',
        `用了「仿佛 / 似乎 / 宛如 / 犹如」（「${soft}」），整段立刻发软`,
        '换成「像」，或者干脆直陈，把比较留给读者',
        soft,
      ),
    );
  } else {
    const likeCount = (text.match(/像/g) ?? []).length;
    if (likeCount > 1) {
      issues.push(
        issue(
          'STORY_METAPHOR',
          'warn',
          `全篇有 ${String(likeCount)} 处「像」，比喻超过一处`,
          '留最准的那一处，其余改成直陈',
        ),
      );
    }
  }

  // 6) 句子长度：全是中等长度 = 机器在排句
  if (sentences.length >= 3) {
    const lengths = sentences.map((s) => charCount(s));
    const max = Math.max(...lengths);
    const min = Math.min(...lengths);
    if (max - min < 6) {
      issues.push(
        issue(
          'STORY_FLAT_RHYTHM',
          'warn',
          `句子长度太均匀（${String(min)}–${String(max)} 字），读起来像在排队`,
          '砍出一句三四字的短句，再拉长一句到二十五字以上',
        ),
      );
    } else if (lengths.every((n) => n >= 15 && n <= 25)) {
      issues.push(
        issue(
          'STORY_FLAT_RHYTHM',
          'warn',
          '每一句都落在 15–25 字之间，没有长短起伏',
          '至少留一句八字以内的短句',
        ),
      );
    }
    if (!lengths.some((n) => n <= 8)) {
      issues.push(
        issue(
          'STORY_NO_SHORT_SENTENCE',
          'info',
          '全篇没有一句八字以内的短句',
          '把其中一个判断压成三到六个字，单独成句',
        ),
      );
    }
  }

  // 7) 结尾升华
  const last = sentences[sentences.length - 1] ?? '';
  if (last && CLICHE_ENDING.test(last)) {
    issues.push(
      issue(
        'STORY_CLICHE_ENDING',
        'error',
        `结尾落成了升华套话（「${last}」）`,
        '砍掉这一句，停在最后一件具体的东西上，不要替照片总结',
        last,
      ),
    );
  }

  // 8) 感叹号 / 省略号
  const tone = sentences.find((s) => PUNCT_TONE.test(s));
  if (tone) {
    issues.push(
      issue(
        'STORY_PUNCT_TONE',
        'warn',
        `用了感叹号或省略号（「${tone}」），图注不用这两样`,
        '改成句号；真需要停顿就把句子断开',
        tone,
      ),
    );
  }

  // 9) 局面判错（v17）：七种局面各有各的写法，写成了别的局面的典型失败形态
  for (const hit of detectSituationFailures(text)) {
    issues.push(issue(hit.code, hit.severity, hit.message, hit.suggestion, hit.excerpt));
  }

  // 10) 太短：一两句撑不起一段
  const total = charCount(text);
  const minChars = options.minChars ?? 40;
  if (total < minChars) {
    issues.push(
      issue(
        'STORY_TOO_SHORT',
        'warn',
        `正文只有 ${String(total)} 字，低于 ${String(minChars)} 字`,
        '补一处画面里可核对的具体物，不要用形容词凑',
      ),
    );
  }

  return issues;
}

/* ------------------------------ 整批 ------------------------------ */

type OpeningKind = 'time' | 'boilerplate' | 'thing' | 'action' | 'trace' | 'other';

const ACTION_OPENING =
  /(?:把|被|正|刚|还|又|已经)[^。！？]{0,8}(?:按|推|拉|放|站|走|坐|抬|低|转|停|亮|灭|开|关|响)/;
const TRACE_OPENING = /(留着|还剩|剩下|没喝完|没拧干|还热|湿着|空了|歪|缺了|落了一层)/;

const OPENING_LABELS: Record<OpeningKind, string> = {
  time: '时间',
  boilerplate: '报幕词',
  thing: '一件东西',
  action: '一个动作',
  trace: '一处痕迹',
  other: '其他',
};

/** 这一篇第一句用的是哪种起笔（五种起笔轮换是否真的轮起来了） */
export function openingKindOf(story: string): OpeningKind {
  const first = splitSentences(story)[0] ?? '';
  if (!first) return 'other';
  if (opensWithTime(story)) return 'time';
  if (opensWithBoilerplate(story)) return 'boilerplate';
  if (isCompositionOpening(first)) return 'other';
  if (TRACE_OPENING.test(first)) return 'trace';
  if (ACTION_OPENING.test(first)) return 'action';
  return 'thing';
}

/**
 * 整批自检：单张都合格，排在一起仍然可能像一个模子 ——
 * 这正是用户说的「整本读下来有股半成品的味道」的来源。
 */
export function auditBatch(photos: BatchPhotoCopy[], options: BatchAuditOptions = {}): AuditIssue[] {
  const issues: AuditIssue[] = [];
  if (photos.length === 0) return issues;

  const titles = photos.map((p) => p.title.trim()).filter(Boolean);
  const used = (options.existingTitles ?? []).map((t) => t.trim()).filter(Boolean);
  const all = [...used, ...titles];

  // 1) 同一种句式用太多
  const shapes = countTitleShapes(titles);
  for (const [shape, count] of Object.entries(shapes)) {
    if ((count ?? 0) >= SHAPE_REPEAT_LIMIT) {
      const label = TITLE_SHAPE_LABELS[shape as TitleShape] ?? shape;
      issues.push(
        issue(
          'BATCH_TITLE_SHAPE_REPEAT',
          'warn',
          `有 ${String(count)} 张标题都是「${label}」句式`,
          '换掉其中两张的字数与断句（换措辞和长度，不换命名法）',
        ),
      );
    }
  }

  // 2) 破折号 / 逗号模板额度
  const dash = all.filter((t) => looksLikeDashTemplate(t)).length;
  if (dash > 2) {
    issues.push(
      issue(
        'BATCH_TITLE_DASH_BUDGET',
        'error',
        `整批有 ${String(dash)} 张标题用了破折号模板（X—Y），超出两张额度`,
        '只留两张真正构成对立的，其余改成单点命名',
      ),
    );
  }
  const comma = commaTemplateCount(all);
  if (comma > 2) {
    issues.push(
      issue(
        'BATCH_TITLE_COMMA_BUDGET',
        'warn',
        `整批有 ${String(comma)} 张是「地点，时刻」两段式，超出两张额度`,
        '其余改成不带逗号的名字，避免整本像档案目录',
      ),
    );
  }

  // 3) 两字标题超过三分之一
  const shortOnes = titles.filter((t) => charCount(t) <= 2).length;
  if (titles.length >= 3 && shortOnes * 3 > titles.length) {
    issues.push(
      issue(
        'BATCH_TITLE_SHORT_OVERFLOW',
        'warn',
        `${String(shortOnes)}/${String(titles.length)} 张标题只有两个字，竖排像清单`,
        '把其中几张补一个限定，写到四个字以上',
      ),
    );
  }

  // 4) 批内撞车（上游可能没传 existingTitles）
  for (let i = 0; i < titles.length; i += 1) {
    for (let j = i + 1; j < titles.length; j += 1) {
      if (isNearDuplicate(titles[i]!, titles[j]!)) {
        issues.push(
          issue(
            'BATCH_TITLE_NEAR_DUPLICATE',
            'error',
            `「${titles[i]!}」与「${titles[j]!}」重复或过于近似`,
            '把后面那张换成另一个局面，别只加量词',
          ),
        );
      }
    }
  }

  // 5) 起笔扎堆：同一个起笔方式超过一半，整批读起来就是同一个开头
  const kinds = photos.map((p) => openingKindOf(p.story));
  const counts = new Map<OpeningKind, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  for (const [kind, count] of counts) {
    if (kind === 'time' || kind === 'boilerplate') continue;
    if (count * 2 > photos.length && photos.length >= 4) {
      issues.push(
        issue(
          'BATCH_OPENING_REPEAT',
          'warn',
          `${String(count)}/${String(photos.length)} 篇都以「${OPENING_LABELS[kind]}」起笔`,
          '按「东西 → 动作 → 时间 / 天气 → 别人的痕迹」轮着换，同一批不超过一半',
        ),
      );
    }
  }

  // 6) 时间开头超比例
  const timeCount = kinds.filter((k) => k === 'time').length;
  const ratio = options.timeOpeningRatio ?? 1 / 3;
  if (timeCount > Math.floor(photos.length * ratio)) {
    issues.push(
      issue(
        'BATCH_OPENING_TIME_OVERFLOW',
        'warn',
        `${String(timeCount)}/${String(photos.length)} 篇以时间起笔，超过三分之一`,
        '其余几篇从一件东西或一个动作写起，把时间挪到第二句以后',
      ),
    );
  }

  // 7) 断句节奏整批一致：句长分布几乎相同
  if (photos.length >= 4) {
    const profiles = photos.map((p) => splitSentences(p.story).map((s) => Math.round(charCount(s) / 5)).join('-'));
    const firstProfile = profiles[0] ?? '';
    const same = profiles.filter((p) => p === firstProfile).length;
    if (firstProfile && same * 2 > photos.length) {
      issues.push(
        issue(
          'BATCH_RHYTHM_UNIFORM',
          'warn',
          `${String(same)}/${String(photos.length)} 篇的句长分布几乎一样`,
          '让其中两三篇用长短差距更大的句子，不要每篇都是「中-中-短」',
        ),
      );
    }
  }

  return issues;
}

/* ------------------------------ 汇总 ------------------------------ */

export function summarizeAudit(issues: AuditIssue[]): AuditSummary {
  let errors = 0;
  let warnings = 0;
  let penalty = 0;
  for (const item of issues) {
    if (item.severity === 'error') errors += 1;
    if (item.severity === 'warn') warnings += 1;
    penalty += SEVERITY_WEIGHT[item.severity];
  }
  return {
    issues,
    errors,
    warnings,
    score: Math.max(0, 100 - penalty),
    ok: errors === 0,
  };
}

export function hasBlockingIssue(issues: AuditIssue[]): boolean {
  return issues.some((i) => i.severity === 'error');
}

/** 哪些字段出了问题：界面按字段分组显示 */
export function groupIssuesByField(
  issues: AuditIssue[],
): { title: AuditIssue[]; story: AuditIssue[]; batch: AuditIssue[] } {
  const out: { title: AuditIssue[]; story: AuditIssue[]; batch: AuditIssue[] } = {
    title: [],
    story: [],
    batch: [],
  };
  for (const item of issues) {
    if (item.code.startsWith('TITLE_')) out.title.push(item);
    else if (item.code.startsWith('STORY_')) out.story.push(item);
    else out.batch.push(item);
  }
  return out;
}

/* --------------------------- 单条 / 批量总检 --------------------------- */

export interface CopyAuditInput {
  title: string;
  story: string;
}

export type CopyAuditOptions = TitleAuditOptions & StoryAuditOptions;

/** 单张照片的完整自检：标题 + 故事 */
export function auditCopy(input: CopyAuditInput, options: CopyAuditOptions = {}): AuditIssue[] {
  return [...auditTitle(input.title, options), ...auditStory(input.story, options)];
}

/** 批量自检：逐张跑单张检查，再加整批规则；按张分组返回 */
export function auditMany(
  photos: BatchPhotoCopy[],
  options: BatchAuditOptions = {},
): {
  perPhoto: { id?: string; issues: AuditIssue[]; summary: AuditSummary }[];
  batch: AuditIssue[];
  summary: AuditSummary;
} {
  const perPhoto = photos.map((photo) => {
    const issues = auditCopy(photo, options);
    return { id: photo.id, issues, summary: summarizeAudit(issues) };
  });
  const batch = auditBatch(photos, options);
  const all = [...perPhoto.flatMap((p) => p.issues), ...batch];
  return { perPhoto, batch, summary: summarizeAudit(all) };
}

/* ----------------------------- 安全改写 ----------------------------- */

export interface RepairTitleOptions extends TitleAuditOptions {
  /** 正文：refineTitle 只从正文里取词，不凭空编 */
  story?: string;
  /** 这一批里这是第几张（编号兜底时用） */
  index?: number;
}

export interface RepairTitleResult {
  title: string;
  /** 改写前的问题 */
  issues: AuditIssue[];
  changed: boolean;
  /** 改写后仍存在的问题 */
  remaining: AuditIssue[];
}

/** 安全改写只治这几类硬伤；口味类问题（两段式、偏短）交给提示词与人工 */
const REPAIRABLE: AuditCode[] = [
  'TITLE_TEMPLATE_DASH',
  'TITLE_SERIAL',
  'TITLE_PROP_LABEL',
  'TITLE_TAG_SOUP',
  'TITLE_TOO_LONG',
];

/**
 * 标题安全改写：只在标题命中「模板 / 序列号 / 道具标签 / 超长」这类硬伤时动手。
 *
 * 关键取舍：**只用 refineTitle**（它只会从正文里捞词、拼地名+时刻、做并置或退编号），
 * 不用「加个形容词」「补个后缀」这种把标题改得更假的做法；改完再自检，
 * 只要还剩 error 就退回原标题 —— 宁可留一个已知有问题的标题，也不交一个更糟的。
 */
export function repairTitle(title: string, options: RepairTitleOptions = {}): RepairTitleResult {
  const issues = auditTitle(title, options);
  const fixable = issues.some((i) => REPAIRABLE.includes(i.code));
  if (!fixable) {
    return { title, issues, changed: false, remaining: issues };
  }

  const range = clampTitleRange(options.titleRange ?? undefined);
  const out = refineTitle(title, {
    story: options.story,
    style: options.titleStyle,
    range,
    index: options.index ?? 1,
    existingTitles: options.existingTitles,
  });
  const next = out.title;
  if (next === title) {
    return { title, issues, changed: false, remaining: issues };
  }

  const remaining = auditTitle(next, options);
  if (hasBlockingIssue(remaining)) {
    // 换完还有硬伤：这次改写不算成功
    return { title, issues, changed: false, remaining: issues };
  }
  return { title: next, issues, changed: true, remaining };
}

/** 批量安全改写：逐张修，并把改后的标题回填进已用列表，避免修出新的撞车 */
export function repairTitles(
  photos: BatchPhotoCopy[],
  options: RepairTitleOptions = {},
): { photos: BatchPhotoCopy[]; results: RepairTitleResult[] } {
  const used = [...(options.existingTitles ?? [])];
  const results: RepairTitleResult[] = [];
  const next = photos.map((photo) => {
    const result = repairTitle(photo.title, {
      ...options,
      story: photo.story ?? options.story,
      existingTitles: [...used],
      index: used.length + 1,
    });
    results.push(result);
    used.push(result.title);
    return { ...photo, title: result.title };
  });
  return { photos: next, results };
}

/* --------------------------- 评分与文案的一致性 --------------------------- */

/** 负面判断词：出现在高分照片的「好在哪」里，就说明分数和语气对不上 */
const FAULT_WORDS =
  /(杂乱|凌乱|失焦|跑焦|糊了|过曝|欠曝|欠佳|不足|遗憾|可惜|稍显|美中不足|不尽如人意|主体不清|构图失衡)/;

/** 无保留的夸奖词：出现在低分照片的「好在哪」里，同样对不上 */
const PRAISE_WORDS = /(完美|无可挑剔|惊艳|绝佳|顶级|教科书|一流|恰到好处|毫无瑕疵)/;

/** 「这张别用了」级别的建议：出现在高分照片的「还能怎么改」里，过于苛刻 */
const RETRY_WORDS = /(重拍|换一张|不要用|别用|废片|留不下来|不能用)/;

export interface CopyConsistencyInput {
  /** 总分：可以直接给数字，也可以给带 overall 的评分对象 */
  score?: { overall: number } | number | null;
  /** 「好在哪」：字符串或字符串数组 */
  whyGood?: string | string[] | null;
  /** 「还能怎么改」：字符串或字符串数组 */
  improve?: string | string[] | null;
}

function scoreOf(input: CopyConsistencyInput): number | null {
  const raw = input.score;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (raw && typeof raw === 'object' && typeof raw.overall === 'number') {
    return Number.isFinite(raw.overall) ? raw.overall : null;
  }
  return null;
}

function textOf(value: string | string[] | null | undefined): string {
  if (!value) return '';
  return (Array.isArray(value) ? value.join(' ') : value).trim();
}

/**
 * 评分与文案语气的一致性（v17）。
 *
 * 只判三件数得出来的事，不管文笔：
 * 1. 高分（≥85）却在「好在哪」里挑毛病 —— 分数和图注各说各的；
 * 2. 低分（≤60）却在「好在哪」里无保留夸奖 —— 图注吹得比分数高；
 * 3. 高分（≥85）却建议重拍 / 换一张 —— 建议和分数打架。
 *
 * 全部记 warn：这类偏差不影响照片能不能用，只影响这页读起来可不可信。
 */
export function auditCopyConsistency(input: CopyConsistencyInput): AuditIssue[] {
  const overall = scoreOf(input);
  if (overall === null) return [];

  const issues: AuditIssue[] = [];
  const whyGood = textOf(input.whyGood);
  const improve = textOf(input.improve);

  if (overall >= 85) {
    const fault = FAULT_WORDS.exec(whyGood);
    if (fault) {
      issues.push(
        issue(
          'COPY_SCORE_TONE_MISMATCH',
          'warn',
          `总分 ${String(overall)} 分，但「好在哪」里写了「${fault[1]}」，语气和分数相反`,
          '高分照片的「好在哪」只写成立的东西；不足一律挪到「还能怎么改」',
          whyGood.slice(0, 40),
        ),
      );
    }
    const retry = RETRY_WORDS.exec(improve);
    if (retry) {
      issues.push(
        issue(
          'COPY_SCORE_ADVICE_ON_HIGH',
          'warn',
          `总分 ${String(overall)} 分，却建议「${retry[1]}」，建议和分数打架`,
          '高分照片只提具体的下一步改法，不提重拍或弃用',
          improve.slice(0, 40),
        ),
      );
    }
  }

  if (overall <= 60) {
    const praise = PRAISE_WORDS.exec(whyGood);
    if (praise) {
      issues.push(
        issue(
          'COPY_SCORE_PRAISE_ON_LOW',
          'warn',
          `总分只有 ${String(overall)} 分，「好在哪」却写「${praise[1]}」，夸得比分数高`,
          '低分照片的「好在哪」只写这一帧仍然成立的那一点，不加无保留的夸奖',
          whyGood.slice(0, 40),
        ),
      );
    }
  }

  return issues;
}

/* ----------------------------- 正文安全改写 ----------------------------- */

export type RepairStoryOptions = StoryAuditOptions;

export interface RepairStoryResult {
  story: string;
  /** 改写前的问题 */
  issues: AuditIssue[];
  changed: boolean;
  /** 改写后仍存在的问题 */
  remaining: AuditIssue[];
  /** 这次动了哪几刀，人能读的一句话一条 */
  notes: string[];
}

function countSeverity(issues: AuditIssue[], severity: AuditSeverity): number {
  return issues.filter((i) => i.severity === severity).length;
}

/**
 * 正文安全改写（v17）：只做「整句删掉」这一种确定性动作。
 *
 * 治两类硬伤：
 * - STORY_CLICHE_ENDING：结尾升华句，从末尾往前删，删到不再命中为止；
 * - STORY_PHOTO_PROCESS / STORY_EQUIPMENT：整句都是拍摄过程或器材参数，整句删。
 *
 * 三条保守红线：不新增一个字、删完不能少于 minChars、删完句数不能为 0；
 * 改完再自检，问题数量没有严格变少就退回原文 —— 宁可交一个有已知问题的原文，
 * 也不交一个被改坏的版本。
 */
export function repairStory(story: string, options: RepairStoryOptions = {}): RepairStoryResult {
  const issues = auditStory(story, options);
  const notes: string[] = [];
  const minChars = options.minChars ?? 40;

  const endings = issues.filter((i) => i.code === 'STORY_CLICHE_ENDING');
  const junkSentence = issues.filter(
    (i) => i.code === 'STORY_PHOTO_PROCESS' || i.code === 'STORY_EQUIPMENT',
  );
  if (endings.length === 0 && junkSentence.length === 0) {
    return { story, issues, changed: false, remaining: issues, notes };
  }

  // splitSentences 用后行断言切分，末尾空串要滤掉，否则拼回去会多出句号
  let sentences = story
    .split(/(?<=[。！？…])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  // 1) 从末尾往前砍升华句
  let cutEnding = 0;
  while (sentences.length > 1 && CLICHE_ENDING.test(sentences[sentences.length - 1] ?? '')) {
    sentences = sentences.slice(0, -1);
    cutEnding += 1;
  }
  if (cutEnding > 0) notes.push(`砍掉结尾升华句 ${String(cutEnding)} 句`);
  // 第 1 步之后的形状：第 2 步如果删过头，就退回到这里，而不是退回全文
  const afterEnding = [...sentences];

  // 2) 删掉整句的拍摄过程 / 器材参数（至少留两句，否则这一段就不成段了）
  const junkExcerpts = junkSentence.map((i) => i.excerpt ?? '');
  const beforeJunk = sentences.length;
  let removedJunk = beforeJunk - sentences.length;
  sentences = sentences.filter((sentence) => {
    const isJunk =
      isPhotoProcess(sentence) ||
      EQUIPMENT_TALK.test(sentence) ||
      junkExcerpts.some((ex) => ex.length > 0 && sentence.includes(ex));
    return !isJunk;
  });
  removedJunk = beforeJunk - sentences.length;
  if (removedJunk > 0 && sentences.length < 2) {
    // 删过头了：这一步不成立，退回到只做第 1 步的样子
    sentences = [...afterEnding];
    removedJunk = 0;
  }
  if (removedJunk > 0) {
    notes.push(`删掉拍摄过程 / 器材句 ${String(removedJunk)} 句`);
  }

  const next = sentences.join('');
  if (next === story || sentences.length === 0) {
    return { story, issues, changed: false, remaining: issues, notes: [] };
  }
  if (charCount(next) < minChars) {
    // 删完太短，等于把正文废掉了
    return { story, issues, changed: false, remaining: issues, notes: [] };
  }

  const remaining = auditStory(next, options);
  const beforeErrors = countSeverity(issues, 'error');
  const afterErrors = countSeverity(remaining, 'error');
  const beforeWarns = countSeverity(issues, 'warn');
  const afterWarns = countSeverity(remaining, 'warn');
  const improved = afterErrors < beforeErrors || (afterErrors === beforeErrors && afterWarns < beforeWarns);
  if (!improved) {
    return { story, issues, changed: false, remaining: issues, notes: [] };
  }
  return { story: next, issues, changed: true, remaining, notes };
}

/** 生成一段人能读的自检报告（日志 / 批量报数用） */
export function formatAuditReport(issues: AuditIssue[]): string {
  if (issues.length === 0) return '自检通过';
  const order: Record<AuditSeverity, number> = { error: 0, warn: 1, info: 2 };
  return [...issues]
    .sort((a, b) => order[a.severity] - order[b.severity])
    .map((i) => `[${i.severity}] ${i.code}：${i.message}；建议：${i.suggestion}`)
    .join('\n');
}

/** 句式分布快照（调试与测试用：这批标题写了哪几种句式） */
export function shapeSnapshot(titles: string[]): { title: string; shape: TitleShape }[] {
  return titles.map((title) => ({ title, shape: shapeOf(title) }));
}

/** 破折号 / 逗号模板在整批里的占比，0–1 */
export function templateShare(titles: string[]): { dash: number; comma: number } {
  return {
    dash: dashTemplateShare(titles),
    comma: titles.length === 0 ? 0 : commaTemplateCount(titles) / titles.length,
  };
}