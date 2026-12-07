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
  isPlaceAnchoredTitle,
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
  // v20：字数上限。v19 只有下限、只有 warn，medium 交 113/115/117 字也照样通过；
  // 上限从来没有判定过，long 交 340 字也只是被 polish 悄悄裁掉，用户看不到原因。
  | 'STORY_TOO_LONG'
  // 故事 · 局面（v17：先判局面再落笔，判错的典型形态）
  | 'STORY_ANTICIPATION'
  | 'STORY_LISTING'
  | 'STORY_OFF_CANVAS'
  | 'STORY_CAUSAL_TELL'
  | 'STORY_PLACE_STATE_OPENING'
  | 'STORY_ABSTRACT_NOUN'
  // 故事 · 节奏（v18：可数的节奏规则，prompt 里给了判据，这里给判定）
  | 'STORY_SENTENCE_START_REPEAT'
  | 'STORY_NO_TIME_TRACE'
  // 评分与文案的一致性（v17）
  | 'COPY_SCORE_TONE_MISMATCH'
  | 'COPY_SCORE_PRAISE_ON_LOW'
  | 'COPY_SCORE_ADVICE_ON_HIGH'
  // 评分与文案的一致性（v18：90 分以上必须是具体赞美）
  | 'COPY_SCORE_VAGUE_PRAISE'
  // 整批
  | 'BATCH_TITLE_SHAPE_REPEAT'
  | 'BATCH_TITLE_DASH_BUDGET'
  | 'BATCH_TITLE_COMMA_BUDGET'
  | 'BATCH_TITLE_SHORT_OVERFLOW'
  | 'BATCH_TITLE_NEAR_DUPLICATE'
  | 'BATCH_OPENING_REPEAT'
  | 'BATCH_OPENING_TIME_OVERFLOW'
  | 'BATCH_RHYTHM_UNIFORM'
  // 整批 · 标题多样性（v18）
  | 'BATCH_TITLE_HEAD_REPEAT'
  | 'BATCH_TITLE_TAIL_REPEAT'
  | 'BATCH_TITLE_SKELETON_REPEAT'
  | 'BATCH_TITLE_LENGTH_FLAT'
  /** v20：「方位/地点 + 名词」这一种模具在一批里过半 */
  | 'BATCH_TITLE_PLACE_REPEAT'
  // 整批 · 正文节奏（v18）
  | 'BATCH_OPENING_CONSECUTIVE'
  | 'BATCH_SENTENCE_COUNT_UNIFORM'
  // 整批 · 起手（v20：方位词起手单独统计，不动 OpeningKind）
  | 'BATCH_OPENING_DIRECTIONAL';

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
  /** 故事字数下限：低于它就提一句 */
  minChars?: number;
  /**
   * v20：故事字数上限。
   * v19 及以前上限完全没在这里判过（注释原话是「上限由 story-length 收口，不在这里判」），
   * 结果是 polish 悄悄按句裁掉、用户看不到原因；长句删不动时交上来的就是超长正文。
   * 只有调用方给了真实区间（用户选过短/中/长）才判，不给就一律不判，免得把历史调用判红。
   */
  maxChars?: number;
  /**
   * v20：字数区间是用户明确设定的硬区间 —— 越界提成 error。
   * 默认 false 时保持 v19 的 warn 语义：schema 之外的调用（repair、预览自检）
   * 不该因为「一段 46 字的范例」被拦下。
   */
  strictLength?: boolean;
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

/**
 * 能推断出时间的痕迹（v18）。
 *
 * 「静物必须有一句写不在画面里但能推出来的时间」这条规则，靠的不是「某天」
 * 这种填空，而是「水渍还没干」「烟灰是满的」「灯泡还亮着」——
 * 从当下的状态反推出刚刚发生过什么。所以这里把时间分成两路：写明的钟点日期，
 * 和只有现场才成立的状态词，两样都算「读得出时间」。
 */
const TIME_TRACE =
  /(?:(?:凌晨|清晨|清早|早晨|早上|一早|上午|中午|正午|午后|下午|傍晚|入夜|夜里|夜晚|深夜|午夜|半夜|天亮|天刚亮|天还没亮|天快黑|天黑|黄昏|日落|日出|雪后|雨后|雪停|雨停|散场后|收工后|当晚|第二天)|(?:[0-9０-９]{1,2}|[一二三四五六七八九十两零〇]{1,3})点|(?:19|20)\d{2}年|(?:今天|昨天|前天|明天|上周|去年|那天|这时|刚刚|刚才|后来|清晨前|天黑前)|(?:留着|还剩|剩下|没喝完|没拧干|没干|还热|还亮|还湿|湿着|空了|歪了|缺了|落了一层|落满|积了|蒙着|结了|化开|凉了|温的|新擦|刚擦|刚扫|刚拖|刚洗))/;

/**
 * 篇内连续两句同一起头（v18）。
 *
 * 只比前两个字，不比语义：让读者出戏的往往不是意思重复，而是眼睛连着
 * 读两遍同一个词的那种「模板感」。数字起头（「三只」「十二号」）不算，
 * 那是有意的并列，不是笔力不够。
 */
function consecutiveStartRepeat(sentences: string[]): [string, string, string] | null {
  for (let i = 1; i < sentences.length; i += 1) {
    const prev = (sentences[i - 1] ?? '').trim();
    const cur = (sentences[i] ?? '').trim();
    const head = prev.slice(0, 2);
    if (head.length < 2 || head !== cur.slice(0, 2)) continue;
    if (/^[0-9０-９一二三四五六七八九十]/.test(head)) continue;
    return [prev, cur, head];
  }
  return null;
}

/**
 * 全篇没有人物、没有动作、也没有说话，只有物件与状态 —— 这就是静物。
 * 静物最容易写成说明书，所以「读不出时间」这一条只盯它，不去打扰人像与街拍。
 */
const STATIC_SUBJECT = /[人他她我你手走站坐跑举抱搬推拉说笑看喊叫蹲靠坐]/;

function looksStatic(text: string): boolean {
  return !STATIC_SUBJECT.test(text);
}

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

  // 9.5) 篇内节奏（v18）：prompt 里给了五条「数得出来」的节奏规则，
  //      其中开头方式这一条可以在单篇内自查 —— 连续两句用同一种开头，
  //      读起来就是同一个模子复读，哪怕每句本身都合格。
  //      这一条只记 warn：句子本身没错，是排列顺序的问题，能改就改。
  const repeatedStart = consecutiveStartRepeat(sentences);
  if (repeatedStart) {
    issues.push(
      issue(
        'STORY_SENTENCE_START_REPEAT',
        'warn',
        `连续两句用同一种方式开头（「${repeatedStart[0]}」「${repeatedStart[1]}」都以「${repeatedStart[2]}」起头）`,
        '把其中一句换个开头：改成这件东西在哪、或它之前是什么样',
        repeatedStart[1],
      ),
    );
  }

  // 9.6) 静物类缺「不在画面里却能推出来的时间」（v18）：
  //      静物最容易被写成一份说明书 —— 有什么、什么颜色、摆在哪儿。
  //      真正让静物活起来的，是那点只能推出来、看不见的时间（还热、刚擦过、
  //      水渍还是湿的）。这一条只对「全篇都读不出时间」的短正文报 info：
  //      它不判错，只提醒这里还有一层没写。
  if (sentences.length >= 2 && looksStatic(text) && !TIME_TRACE.test(text)) {
    issues.push(
      issue(
        'STORY_NO_TIME_TRACE',
        'info',
        '整段读不出时间：既没有钟点日期，也没有「还热、没干、落了一层」这类能推断先后的痕迹',
        '补一句只有这一张才成立的时间证据（「水渍还没干」「烟灰是满的」），不要写「某天」',
      ),
    );
  }

  // 10) 字数：短了 / 长了
  // v19 只有下限、只有 warn，于是 medium 交出 113/115/117 字（实测五张里三张）照样通过，
  // 用户拿到的是「已保留原文」的正文，长度约束等于没生效。
  // v20：
  //  · 上限终于有判定（STORY_TOO_LONG），默认不判，只有调用方给了 maxChars 才判；
  //  · 用户明确设了长度区间（strictLength）时，越界提成 error —— 只有 error 才会被
  //    schema.ts 写进用户可见的 warnings，warn 级的长度问题等于看不见；
  //  · 没设区间时保持 v19 的 warn 语义，repairStory 之类的内部调用不受影响。
  const total = charCount(text);
  const minChars = options.minChars ?? 40;
  const tooShort = total < minChars;
  const tooLong = options.maxChars !== undefined && total > options.maxChars;
  // 只有「用户明确设了长度区间」才把越界提成 error；否则保持 v19 的 warn 语义，
  // 免得预览自检、repairStory 这类内部调用因为一段短范例被判成硬伤。
  const lengthSeverity: AuditSeverity =
    options.strictLength && options.minChars !== undefined ? 'error' : 'warn';
  if (tooShort) {
    issues.push(
      issue(
        'STORY_TOO_SHORT',
        lengthSeverity,
        `正文只有 ${String(total)} 字，低于 ${String(minChars)} 字`,
        '补一处画面里可核对的具体物：材质与磨损、光的落点、身体动作、环境的可见线索；不要用形容词凑',
      ),
    );
  }
  if (tooLong && options.maxChars !== undefined) {
    issues.push(
      issue(
        'STORY_TOO_LONG',
        lengthSeverity,
        `正文有 ${String(total)} 字，超出 ${String(options.maxChars)} 字上限`,
        '整句删掉最不打紧的那一句（通常是形容词最多、信息最少的那句），不要删成半句，也别改成更短的比喻',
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
export function openingKindOf(story: string): OpeningKind {  const first = splitSentences(story)[0] ?? '';
  if (!first) return 'other';
  if (opensWithTime(story)) return 'time';
  if (opensWithBoilerplate(story)) return 'boilerplate';
  if (isCompositionOpening(first)) return 'other';
  if (TRACE_OPENING.test(first)) return 'trace';
  if (ACTION_OPENING.test(first)) return 'action';
  return 'thing';
}

/**
 * v20：方位词起手。
 *
 * v19 实测：一批五张的第一句是「崖沿的裂缝里卡着…」「左边砖墙上有一行…」「右前爪伸出了网底」，
 * 三张全是方位起手，可 openingKindOf 把它们统统归到 'thing'（或 'action'），
 * auditBatch 的起手统计根本看不见这个模具。
 *
 * 这里**不改 OpeningKind**：batch-context 的计数键、ROTATING_OPENINGS 的轮换池、
 * 一批既有单测都绑在它上面，改联合类型会把「轮换建议」也一起打乱。
 * 单独加一支判据，只用于统计与报码。
 */
const DIRECTION_OPENING =
  /^(?:画面|照片|取景框)?\s*(?:左边|右边|左侧|右侧|左上|右上|左下|右下|正中|中间|中央|上方|下方|前边|后边|前景|背景|远处|近处|更远处|角落里|角落|边上|一侧|另一侧|头顶|脚下|地面上|墙上|桌上|桌上边|手边|身侧)/;

/** 这一篇第一句是不是方位词起手（左边/右侧/前景/远处…） */
export function isDirectionalOpening(story: string): boolean {
  const first = (splitSentences(story)[0] ?? '').trim();
  if (!first) return false;
  // 时间与报幕词已经各有自己的码，不重复计
  if (opensWithTime(story) || opensWithBoilerplate(story)) return false;
  return DIRECTION_OPENING.test(first);
}

/** 数一批里方位词起手有几张（分母是全部非空正文） */
export function countDirectionalOpenings(stories: readonly string[]): {
  total: number;
  directional: number;
  share: number;
  stories: string[];
} {
  const list = stories.filter((s) => typeof s === 'string' && s.trim().length > 0);
  const hits = list.filter((s) => isDirectionalOpening(s));
  return {
    total: list.length,
    directional: hits.length,
    share: list.length === 0 ? 0 : hits.length / list.length,
    stories: hits,
  };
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

  // 8) 连续三张同一种起手（v18）：BATCH_OPENING_REPEAT 数的是「整批过半」，
  //    但真正让人翻页时觉得「又是这个开头」的，是**连着**三张都一样。
  //    中间隔一张就断掉了，所以这里只认连续段落，且把 time/boilerplate 也算进来
  //    —— 连续三个时间开头比整批三分之一更刺眼。
  if (photos.length >= 3) {
    let run = 1;
    let runKind: OpeningKind = kinds[0]!;
    let worstKind: OpeningKind | null = null;
    let worstRun = 1;
    for (let i = 1; i < kinds.length; i += 1) {
      if (kinds[i] === runKind) {
        run += 1;
        if (run > worstRun) {
          worstRun = run;
          worstKind = runKind;
        }
      } else {
        run = 1;
        runKind = kinds[i]!;
      }
    }
    if (worstKind && worstRun >= 3) {
      issues.push(
        issue(
          'BATCH_OPENING_CONSECUTIVE',
          'warn',
          `连着 ${String(worstRun)} 篇都以「${OPENING_LABELS[worstKind]}」起笔`,
          '把中间那一篇的开头换掉：宁可从半句动作写起，也不要连排三个同形开头',
        ),
      );
    }
  }

  // 9) 句数整批一样（v18）：BATCH_RHYTHM_RULES 第 6 条要求「三句、四句、五句都要有」，
  //    这一条此前没有任何本地判据，模型可以一直交三段式而不会被发现。
  //    句数是最粗的节奏，先把它管住，再谈句长分布（第 7 条）。
  if (photos.length >= 4) {
    const counts = photos.map((p) => splitSentences(p.story).length);
    const first = counts[0] ?? 0;
    const same = counts.filter((n) => n === first).length;
    if (first > 0 && same === photos.length) {
      issues.push(
        issue(
          'BATCH_SENTENCE_COUNT_UNIFORM',
          'warn',
          `${String(same)}/${String(photos.length)} 篇都是 ${String(first)} 句，整批没有节奏起伏`,
          '挑两三篇各加一句或减一句：长的那篇多写一处痕迹，短的那篇停在最要紧的东西上',
        ),
      );
    }
  }

  // 10) 方位词起手扎堆（v20）：
  //     v19 实测一批五张里有三张第一句是「崖沿的裂缝里卡着…」「左边砖墙上有一行…」
  //     「右前爪伸出了网底」—— 全是方位起手，但 openingKindOf 把它们归进 thing/action，
  //     第 5、8 条判据都看不见。方位起手是「像机器写的」最直接的信号：读者不会从
  //     画框左边开始看一张照片。判据：三张以上、且占一半，才报。
  if (photos.length >= 3) {
    const directional = countDirectionalOpenings(photos.map((p) => p.story));
    if (directional.directional >= 3 && directional.directional * 2 >= directional.total) {
      issues.push(
        issue(
          'BATCH_OPENING_DIRECTIONAL',
          'warn',
          `${String(directional.directional)}/${String(directional.total)} 篇以方位词起笔（「左边 / 前景 / 远处」这类）`,
          '换掉其中至少两张：从这件东西本身、从动作，或从数量写起，不要让读者每次都被指到画框的一角',
          directional.stories[0],
        ),
      );
    }
  }

  return issues;
}

/**
 * 标题的「句式骨架」（v18）。
 *
 * 和 title-doctor 的 shapeOf 分工不同：shapeOf 判的是命名法（并置 / 地名+时刻 /
 * 单一实物词…），用来管「同一种命名法用太多」；这里判的是**词组结构**，
 * 用来管「一批标题长得像一个人写的」。「X 的 Y」是最典型的模板：
 * 每一条单看都合格，排成一页就露出同一个模具。
 * 顺序按特异性从强到弱排，先命中的骨架为准，避免一条标题被数进两组。
 */
export type TitleSkeleton = 'de' | 'parallel' | 'dash' | 'clause' | 'short' | 'proper';

export const TITLE_SKELETON_LABELS: Record<TitleSkeleton, string> = {
  de: '「X 的 Y」',
  parallel: '「X 与 / 和 Y」',
  dash: '破折号并置',
  clause: '逗号分句',
  short: '两个字的词',
  proper: '一个专名',
};

export function titleSkeletonOf(title: string): TitleSkeleton {
  const t = title.trim();
  if (charCount(t) <= 2) return 'short';
  if (/[与和]/.test(t)) return 'parallel';
  if (/[—–-]/.test(t)) return 'dash';
  if (/[，,、]/.test(t)) return 'clause';
  if (/的/.test(t)) return 'de';
  return 'proper';
}

/** 标题长度档（v18）：字数分布也是一批标题的指纹 */
export type TitleLengthBand = 'two' | 'threeFour' | 'fiveSix' | 'sevenPlus';

const TITLE_LENGTH_BAND_LABELS: Record<TitleLengthBand, string> = {
  two: '两字',
  threeFour: '三到四字',
  fiveSix: '五到六字',
  sevenPlus: '七字以上',
};

export function titleLengthBandOf(title: string): TitleLengthBand {
  const n = charCount(title.trim());
  if (n <= 2) return 'two';
  if (n <= 4) return 'threeFour';
  if (n <= 6) return 'fiveSix';
  return 'sevenPlus';
}

/**
 * 一批标题排在一起像不像同一个模具印出来的（v18）。
 *
 * 为什么单看合格还要判整批：用户说的「像模板」不是某一条写坏了，
 * 而是二十条里十九条都以「的」结尾、都是五到六字、都以同一个字起头 ——
 * 单条自检（auditTitle）永远看不到这件事，只有把整批放在一起才数得出来。
 *
 * 四条判据都要求「至少三条标题」且「某一类明显过半（或达到三条）」才报，
 * 目的不是把正常的一批也打回去：三张照片全用「X 的 Y」确实会读成模板，
 * 但三张里只有两张同骨架，那是节奏，不是模板。
 */
export function auditTitleBatch(titles: string[]): AuditIssue[] {
  const issues: AuditIssue[] = [];
  const list = titles.map((t) => t.trim()).filter(Boolean);
  // 两条以下谈不上一批的分布；空数组让调用方少写一个 if
  if (list.length < 3) return issues;

  // 1) 首字重复：同一个字起头的标题多到一眼就看出来
  const heads = new Map<string, number>();
  for (const t of list) {
    const head = Array.from(t)[0] ?? '';
    if (head) heads.set(head, (heads.get(head) ?? 0) + 1);
  }
  for (const [head, count] of heads) {
    if (count >= 3 && count * 3 >= list.length * 2) {
      issues.push(
        issue(
          'BATCH_TITLE_HEAD_REPEAT',
          'warn',
          `${String(count)}/${String(list.length)} 条标题都以「${head}」开头`,
          `把其中几条的开头换成照片里另一件东西，别都从同一个字起手`,
          head,
        ),
      );
      break;
    }
  }

  // 2) 尾字重复：中文标题最容易在结尾同构（「…的人」「…的灯」「…之后」）
  const tails = new Map<string, number>();
  for (const t of list) {
    const chars = Array.from(t);
    const tail = chars[chars.length - 1] ?? '';
    if (tail) tails.set(tail, (tails.get(tail) ?? 0) + 1);
  }
  for (const [tail, count] of tails) {
    if (count >= 3 && count * 3 >= list.length * 2) {
      issues.push(
        issue(
          'BATCH_TITLE_TAIL_REPEAT',
          'warn',
          `${String(count)}/${String(list.length)} 条标题都以「${tail}」收尾`,
          '换几条把结尾落在另一个具体名词上（人 / 物 / 地点），不要都收在同一个字',
          tail,
        ),
      );
      break;
    }
  }

  // 3) 句式骨架重复：「X 的 Y」「X 与 Y」这类骨架出现三次就成模板了
  const skeletons = new Map<TitleSkeleton, number>();
  for (const t of list) {
    const key = titleSkeletonOf(t);
    skeletons.set(key, (skeletons.get(key) ?? 0) + 1);
  }
  for (const [skeleton, count] of skeletons) {
    if (count >= 3 && count * 2 >= list.length) {
      issues.push(
        issue(
          'BATCH_TITLE_SKELETON_REPEAT',
          'warn',
          `${String(count)}/${String(list.length)} 条标题是同一个骨架 ${TITLE_SKELETON_LABELS[skeleton]}`,
          '至少换掉一条：改成一个具体的物名，或改写成一句话式的处境',
          TITLE_SKELETON_LABELS[skeleton],
        ),
      );
      break;
    }
  }

  // 4) 长度分布单一：二十条全在五到六字，翻页就像在念同一份清单
  const bands = new Map<TitleLengthBand, number>();
  for (const t of list) {
    const key = titleLengthBandOf(t);
    bands.set(key, (bands.get(key) ?? 0) + 1);
  }
  const crowdedBand = [...bands.entries()].sort((a, b) => b[1] - a[1])[0];
  if (crowdedBand && crowdedBand[1] >= 3 && crowdedBand[1] * 3 > list.length * 2) {
    issues.push(
      issue(
        'BATCH_TITLE_LENGTH_FLAT',
        'warn',
        `${String(crowdedBand[1])}/${String(list.length)} 条标题都在 ${TITLE_LENGTH_BAND_LABELS[crowdedBand[0]]}，字数几乎没有起伏`,
        '至少留两条两字以内的短标题、一条七字以上的长标题，让长短拉开',
      ),
    );
  }

  // 5) 方位 / 地点 + 名词（v20）
  // v19 那批五张是「崖边的十二个人」「巷底那台蓝箱」「后颈那一缕」「铁丝网边」，
  // v20 换成「峡湾崖沿」「消防梯拐角」「铁网边」—— 换的是词，模具没换。
  // 上面四条判据都看不见它：首字尾字各不相同、骨架都算 proper、字数也散得开。
  // 但读者一眼就能看出来：每条标题都在指一个地方，整页像地图索引。
  // 阈值跟「两字标题」那条同口径：至少三条，且过半，才说这是模具。
  const placeAnchored = list.filter((t) => isPlaceAnchoredTitle(t));
  if (placeAnchored.length >= 3 && placeAnchored.length * 2 >= list.length) {
    issues.push(
      issue(
        'BATCH_TITLE_PLACE_REPEAT',
        'warn',
        `${String(placeAnchored.length)}/${String(list.length)} 条标题是「方位/地点 + 名词」这一种（${placeAnchored.slice(0, 3).join('、')}）`,
        '整批只留一条指地方的：其余改成从这件东西本身（就地命名）、从数量，或从关系和临界点起名',
        placeAnchored[0],
      ),
    );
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

/**
 * 空泛形容词（v18）：夸了，但没夸出任何只有这张照片才成立的东西。
 *
 * 「构图很棒」「画面很美」这类话，换一张照片照样成立 —— 恰恰是标题段一直在
 * 反对的「通用词」。90 分以上的照片是这本册子的门面，它的「好在哪」必须能
 * 指到画面里的一处具体证据，否则读者只会觉得这套评分是自说自话。
 */
const VAGUE_PRAISE =
  /(很美|太美|好看|漂亮|出色|优秀|精彩|惊艳|生动|舒服|不错|完美|到位|高级|有质感|有氛围|很稳|水准很高|质感很好|氛围很好|很有感觉|很有味道|很打动人|非常棒|很棒)/;

/**
 * 具体锚点（v18）：数字、方位、颜色、光线 —— 只要「好在哪」里出现任何一个，
 * 就说明它落到了画面上的某个位置，不再是飘着的形容词。
 *
 * 这里刻意不用「名词」做判据：中文里形容词化的名词太多（「构图感」「氛围感」），
 * 用词表判会误判，用可以数的锚点更稳。
 */
const CONCRETE_ANCHOR =
  /(?:[0-9０-９]|[一二三四五六七八九十两半几]|左|右|上沿|下沿|上方|下方|左边|右边|中间|中央|角落|边缘|前景|背景|近处|远处|红|蓝|黄|绿|白|黑|灰|金|银|橙|紫|褐|反光|逆光|侧光|顺光|硬光|柔光|高光|阴影|暗部|亮部|光只|光从|光落|打亮|照亮|虚化|焦外|实处|落在|贴着|压住|撑满|空着)/;

/** 把「好在哪」拆成一条条理由，逐条判，避免一条具体就掩盖了其余全是空话 */
function splitReasons(value: string | string[] | null | undefined): string[] {
  if (!value) return [];
  const raw = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const item of raw) {
    for (const piece of String(item ?? '').split(/[。；;！!？?\n]/)) {
      const line = piece.trim().replace(/^[、，,\s—–-]+/, '');
      if (line) out.push(line);
    }
  }
  return out;
}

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
 * 评分与文案语气的一致性（v17 / v18 加第四档）。
 *
 * 只判数得出来的事，不管文笔：
 * 1. 高分（≥85）却在「好在哪」里挑毛病 —— 分数和图注各说各的；
 * 2. 低分（≤60）却在「好在哪」里无保留夸奖 —— 图注吹得比分数高；
 * 3. 高分（≥85）却建议重拍 / 换一张 —— 建议和分数打架；
 * 4. 极高分（≥90）的「好在哪」全是空泛形容词（v18）—— 分数给到门面级别，
 *    理由却换一张照片照样成立，读者会怀疑这套分数本身。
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

  // 4) 极高分（≥90）却只有空泛形容词（v18）：
  //    必须**每一条**理由都空泛才报 —— 一条指出「光只照亮半张桌」，
  //    其余说得笼统也不该被判，那是写作习惯问题，不是分数问题。
  if (overall >= 90) {
    const reasons = splitReasons(input.whyGood);
    const vague = reasons.filter((line) => VAGUE_PRAISE.test(line) && !CONCRETE_ANCHOR.test(line));
    if (reasons.length > 0 && vague.length === reasons.length) {
      issues.push(
        issue(
          'COPY_SCORE_VAGUE_PRAISE',
          'warn',
          `总分 ${String(overall)} 分，「好在哪」却只有空泛形容词：「${whyGood.slice(0, 30)}」`,
          '90 分以上要说得出画面里的那处证据：光落在哪、哪一块是实的、谁的手停在半空',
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