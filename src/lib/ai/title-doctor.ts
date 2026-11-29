/**
 * 标题体检与重写（0.8.2 补丁）。
 *
 * 为什么需要这一层：
 * 提示词已经写得很狠了（不许写成描述完整的句子、要像画册目录），但便宜模型照样交
 * 「刚拧干的抹布」「压着它的还是那块」这类句子 —— 用户的原话是「还是普通且人机」。
 * 光靠提示词治不住，所以这里加一道机械判定 + 机械重写：
 *
 *  1. 判「句子感」：带人称/指示代词的、带谓词又带「的」的、以「的/着/了/在/是」收尾的，一律算句子。
 *  2. 判「句式/套话」：写成整句的、空泛套话的、超过字数的才动手；单纯的句式统一不动。
 *  3. 重写只用赛事命名的四种构件，且只用照片自己正文里出现过的词：
 *     地名 + 时刻（「青石桥，清晨五点」）、单一实物词（「盐」）、无题编号（「无题 No.04」）、并置（「椅子与雨」）。
 *     ——不用正文里没有的词硬凑，凑不出来就退到编号，编号永远成立。
 *
 * 这一层的输出是确定性的：同一张照片、同一批已用标题，算出来的结果永远一样，单测能钉住。
 */
import type { TitleStyle } from '@/types/domain';

/** 一批照片里允许出现的同句式上限。超过就换句式，否则一眼看过去「全是一个模子」。 */
export const SHAPE_REPEAT_LIMIT = 3;

export type TitleShape = 'numbered' | 'place' | 'parallel' | 'single' | 'proper' | 'clause';

/** 地名构件：只收照片里真的会出现的那种地方词 */
const PLACE_WORDS = [
  '桥', '桥头', '街', '街上', '巷', '弄', '胡同', '码头', '港口', '车站', '站台', '渡口',
  '楼', '楼上', '楼下', '路', '大路', '路口', '厂', '厂房', '院子', '院里', '医院', '学校',
  '广场', '河边', '河岸', '江边', '海边', '岸上', '山坡', '村里', '镇上', '城里', '店里',
  '铺子', '馆子', '公园', '工地', '田里', '堤上', '隧道', '天桥', '阳台', '走廊', '楼梯',
  '窗口', '门口', '门口', '市场', '菜场', '宿舍', '教室', '车间', '屋顶', '天台',
];

/** 时刻构件：钟点、节气、天气节点 */
const TIME_WORDS = [
  '清晨', '早晨', '早上', '上午', '中午', '下午', '傍晚', '黄昏', '夜里', '深夜', '凌晨',
  '天亮', '日落', '入夜', '雨后', '雪后', '起风', '退潮', '涨潮', '初冬', '深秋', '冬天',
  '夏天', '春天', '秋天', '五月', '六月', '七月', '十一月', '十二月', '过年', '开学',
  '五点', '六点', '七点', '八点', '九点', '十点', '十一点', '十二点', '三点', '四点',
];

/** 实物词：能单独印在画册目录上还立得住的那些 */
const THING_WORDS = [
  '盐', '灯', '椅子', '凳子', '桌子', '床', '船', '雨', '铁皮', '绳', '麻绳', '招牌',
  '台阶', '墙', '窗', '门', '碗', '杯子', '水', '灰', '尘', '砖', '网', '布', '线',
  '桶', '盆', '伞', '帽子', '鞋', '手套', '闸', '秤', '梯子', '水泥', '玻璃', '铁门',
  '电表', '门牌', '天线', '树', '叶子', '猫', '狗', '鸟', '云', '雾', '雪', '风',
];

const CLAUSE_LEAD = /^(它|他|她|我|你|我们|他们|她们)(?=$|[^的])/;
const CLAUSE_VERB = /(在|是|有|把|被|着|了|过|都|还|也|又|才|就|正|刚|要|会|能|让|给)/;
/** 句子骨架：把字句、被字句、动词补语（洗得发白）—— 画册目录里不会出现这几种结构 */
const CLAUSE_FRAME = /[把被得]/;
/**
 * 「半句解释」的骨架：副词 + 位移动词，收在名词上（「光只到了半条街」「雨一直落到伞上」）。
 * 这类一眼就是被截断的一句话，目录里不会这么写；而「玻璃上凝了水汽」这种
 * 主谓 + 宾语的短句是合格的图注，不能一起打死。
 */
const CLAUSE_HALF = /(只|一直|正在|已经|还在|都|也|又|就|才|从不|从没)(能|会|要|在|还)?(到|走|落|亮|灭|停|散|照|淌|流|过|进|出|开|合|翻|飘|倒|铺|爬|退|来|去)/;

/**
 * 句子感：这批标题里最刺眼的那种「散文半句」。
 * 0.8.5 改窄了：以前 CLAUSE_LEAD 里有「这/那」，于是「虚焦的那朵」「那天的光」
 * 这种完全合格的省略式名词短语被判成整句、被机械改成「无题 No.10」——
 * 好标题被改坏，比坏标题漏过去更伤。
 */
export function looksLikeClause(title: string): boolean {
  const t = title.trim();
  if (!t) return false;
  if (CLAUSE_FRAME.test(t)) return true;
  if (/[的着了在是和与把被还也都就才又很更最]$/.test(t)) return true;
  if (CLAUSE_VERB.test(t) && t.includes('的')) return true;
  if (CLAUSE_HALF.test(t) && CLAUSE_VERB.test(t)) return true;
  // 人称代词起头还要带谓词骨架才算句子（「它站在雨里」是，「他乡的灯」不是）
  if (CLAUSE_LEAD.test(t) && (CLAUSE_VERB.test(t.slice(2)) || t.length > 6)) return true;
  // 逗号后面接一长段（「北岸，雨把牌子洗得发白」）：地名 + 时刻 只允许两段都短
  const parts = t.split(/[，,]/).filter(Boolean);
  if (parts.length === 2 && parts[1]!.length > 6) return true;
  return false;
}

/**
 * 在一段正文里挑一个构件词。挑**最长的那个**——「桥头」比「桥」具体，
 * 「清晨五点半」里的「清晨」比「早」具体；短词做标题太泛。
 */
const pick = (story: string, words: string[]): string | null => {
  let hit: string | null = null;
  for (const word of words) {
    if (!story.includes(word)) continue;
    if (!hit || word.length > hit.length) hit = word;
  }
  return hit;
};

/** 一段正文里，这件照片「在地的」构件：地名、时刻、实物（去重、按出现顺序） */
export function storyTokens(story: string | undefined): {
  place: string | null;
  time: string | null;
  things: string[];
} {
  const text = story ?? '';
  const things = THING_WORDS.filter((w) => text.includes(w));
  return { place: pick(text, PLACE_WORDS), time: pick(text, TIME_WORDS), things };
}

/**
 * 判句式。判成 clause 的，会在人工改写那一层被换掉。
 * 注意「老张的船」这种专名句不算 clause：它有「的」，但没有谓词。
 */
export function shapeOf(title: string): TitleShape {
  const t = title.trim();
  if (!t) return 'clause';
  if (/^(无题|未命名|习作|untitled)/i.test(t) || /No\.?\s*\d+/i.test(t)) return 'numbered';
  if (looksLikeClause(t)) return 'clause';

  const hasComma = /[，,、·—]/.test(t);
  const hasParallel = /[与和]/.test(t);
  if (hasParallel) return 'parallel';
  if (hasComma) {
    const { place, time } = storyTokens('');
    void place;
    void time;
    // 带逗号或破折号、两段都很短 → 地名+时刻 或 并置，两种都算「有结构的短标题」
    const parts = t.split(/[，,·—]/).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2 && parts.every((p) => p.length <= 6)) return 'place';
  }
  if (t.length <= 4 && !CLAUSE_VERB.test(t)) return 'single';
  return 'proper';
}

/**
 * 空的套话词。模型最爱拿它们拼标题，读起来「像标题」但其实什么都没说：
 * 「时光的痕迹」「光影之间」「岁月的温柔」。
 * 这些词本身不是错，单独做标题甚至能用（「城市」），但和 的/之间 拼起来就是套话。
 */
const ABSTRACT_WORDS =
  /(时光|岁月|光阴|光影|光与影|青春|记忆|往事|流年|生活|日常|城市|世界|人间|温柔|静好|诗意|瞬间|故事|痕迹|呼吸|呢喃|絮语|浅唱|远方|情绪|温度|角落|轮廓|余温|时间|孤独|寂静|静默|美好)/;

/**
 * 套话标题：抽象词 + 的/之间/里的，或者整条就是抽象的几段拼起来。
 * 判定很窄——「盐」「老张的船」「无题 No.04」都过不去，避免把好标题改坏。
 */
export function looksBland(title: string): boolean {
  const t = title.trim();
  if (!t) return false;
  if (!ABSTRACT_WORDS.test(t)) return false;
  if (/的|之间|之中|里的|时|里/.test(t)) return true;
  return t.length <= 4;
}

/** 给提示词用的句式名（「这批已经用过 地名+时刻 ×3」） */export const TITLE_SHAPE_LABELS: Record<TitleShape, string> = {
  numbered: '无题/编号',
  place: '地名+时刻',
  parallel: '并置',
  single: '单一实物词',
  proper: '专名',
  clause: '整句',
};

/** 统计一批标题里每种句式用了多少次 */
export function countTitleShapes(titles: string[]): Partial<Record<TitleShape, number>> {
  const counts: Partial<Record<TitleShape, number>> = {};
  for (const title of titles) {
    if (!title.trim()) continue;
    const shape = shapeOf(title);
    counts[shape] = (counts[shape] ?? 0) + 1;
  }
  return counts;
}

/** 构建器：每种都保证「短、不解释、可核对」；凑不出来返回 null */
const builders = {
  place(story: string): string | null {
    const { place, time } = storyTokens(story);
    // 单字地名太泛（「街，夜里」还不如不写），要么两段都在 2 字以上、要么只有一段够长
    const p = place && titleChars(place) >= 2 ? place : null;
    const t = time && titleChars(time) >= 2 ? time : null;
    if (p && t) return `${p}，${t}`;
    if (p) return p;
    if (t) return t;
    return null;
  },
  single(story: string): string | null {
    const { things } = storyTokens(story);
    return things[0] ?? null;
  },
  parallel(story: string): string | null {
    const { things } = storyTokens(story);
    if (things.length >= 2) return `${things[0]}与${things[1]}`;
    return null;
  },
  proper(story: string): string | null {
    const { things, place } = storyTokens(story);
    const person = /(老人|老头|老太太|孩子|小孩|师傅|老板娘|司机|女人|男人|男孩|女孩)/.exec(story);
    if (person && things[0]) return `${person[1]}的${things[0]}`;
    if (place && things[0]) return `${place}—${things[0]}`;
    return null;
  },
  numbered(index: number): string {
    return `无题 No.${String(Math.max(1, index)).padStart(2, '0')}`;
  },
};

/** 按命名法排出「优先换成的句式」；编号永远垫底（它一定成立） */
function rebuildOrder(style: TitleStyle | undefined): (keyof typeof builders)[] {
  switch (style) {
    case 'concise':
      return ['single', 'numbered'];
    case 'symbol':
      return ['numbered'];
    case 'plain':
      return ['place', 'numbered'];
    case 'cinematic':
      return ['proper', 'place', 'numbered'];
    case 'poetic':
      return ['parallel', 'place', 'numbered'];
    case 'literary':
      return ['place', 'numbered'];
    // 0.8.6：四种「作品名」写法。本地重造只能拼出具体的物/地/时刻，
    // 拼不出真正的关系与处境 —— 所以这里只是兜底，主路径仍然是让模型按提示词写。
    case 'moment':
      return ['single', 'place', 'numbered'];
    case 'state':
      return ['single', 'place', 'numbered'];
    case 'relation':
      return ['parallel', 'place', 'numbered'];
    case 'scale':
      return ['parallel', 'single', 'numbered'];
    default:
      return ['place', 'single', 'numbered'];
  }
}

interface Range {
  min: number;
  max: number;
}

function inRange(text: string, range: Range): boolean {
  const n = titleChars(text);
  return n >= range.min && n <= range.max;
}

/**
 * 0.8.5：从模型自己写的那句话里**回收**一个名字。
 *
 * 整句/套话必须重写，但重写成「地名＋时刻」的模板（甚至「无题 No.10」）反而更人机。
 * 模型那句「光只到了半条街」里其实已经有现成的名字 —— 最后一个助词后面的「半条街」。
 * 所以先在这条标题自己身上拆：去掉状语、去掉助词前的动作，剩下的名词短语
 * 只要落在字数区间里、不是套话、不再是句子，就直接用它。
 */
function salvageName(title: string, range: Range): string | null {
  const parts = title
    .split(/[，,。；;：:、]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const candidates: string[] = [];
  for (const part of parts) {
    let cut = -1;
    for (const ch of ['了', '着', '过', '得', '把', '被', '的']) {
      cut = Math.max(cut, part.lastIndexOf(ch));
    }
    if (cut >= 0 && cut < part.length - 1) candidates.push(part.slice(cut + 1));
    candidates.push(part.replace(/^(这|那|它|他|她|我|你|还是|就是|只是|也是|都是|但是|因为|所以|不过|而且|如果|虽然)+/, ''));
  }
  const ok = candidates
    .map((s) => s.replace(/^[的了着过]+/, '').trim())
    // 回收的必须是一个「名字」：带着 在/了/把/被/让/给/往/从 这些功能词的还是句子碎片，不要
    .filter((s) => s && !/[了着过在把被得让人给朝向往从对为用是有就]/.test(s))
    .filter((s) => s && !looksBland(s) && !looksLikeClause(s) && !looksLikeSerial(s) && !looksLikeTagSoup(s) && inRange(s, range));
  if (!ok.length) return null;
  // 挑最长的那个：信息最多，也最像一个名字
  ok.sort((a, b) => titleChars(b) - titleChars(a));
  return ok[0]!;
}

/**
 * 把一条标题收拾成「画册目录里的一行字」。
 * 只在这几种情况下动手，其余原样放行（模型偶尔也能写对，不要一律重写）：
 *  - 有句子感（clause）
 *  - 超长（> max）
 */
export function refineTitle(
  title: string,
  ctx: {
    story?: string;
    style?: TitleStyle;
    range: Range;
    /** 这张是本批第几张（1 起），编号兜底用 */
    index?: number;
    existingTitles?: string[];
  },
): { title: string; note: string | null } {
  const existing = ctx.existingTitles ?? [];
  const range = ctx.range;
  const shape = shapeOf(title);

  if (shape === 'clause') {
    const next = rebuild(title, ctx, pathOf(existing, [shape]));
    if (next) return { title: next, note: '标题写成了句子，换成「' + next + '」' };
  }

  // 0.8.5：车牌 / 型号 / 参数 / 编号不是标题（「粤B·8Z123」）。按命名法重造一个，
  // 重造不出来就让下面的流程收口（超长/不足），最后兜底编号。
  if (shape !== 'numbered' && looksLikeSerial(title)) {
    const next = rebuild(title, ctx, pathOf(existing, [shape]));
    if (next && next !== title) {
      return { title: next, note: '标题是车牌/型号/参数，换成「' + next + '」' };
    }
  }

  // 0.8.6：标签串不是标题（「雨夜·街头·霓虹」）—— 那是搜索关键词，不是作品名
  if (shape !== 'numbered' && looksLikeTagSoup(title)) {
    const next = rebuild(title, ctx, pathOf(existing, [shape]));
    if (next && next !== title) return { title: next, note: '标题是标签串，换成「' + next + '」' };
  }

  // 空的套话（「时光的痕迹」）：换成像话的一行字，而不是换个套话继续
  if (looksBland(title)) {
    const next = rebuild(title, ctx, pathOf(existing, [shape]));
    if (next && next !== title) return { title: next, note: '标题是套话，换成「' + next + '」' };
  }

  if (titleChars(title) > range.max) {
    // 0.8.5：超长多半是模型写成了描述句（「雨夜街边的面馆灯箱还亮着最后一盏」）。
    // 先按用户选的命名法重造一个名字（用正文里的地名/时刻/物名），比硬截自然；
    // 重造不出来才退到截断，且只在这些分隔符处切 —— 在「的」处切会留下「雨夜街边的」这种残句。
    const rebuilt = rebuild(title, ctx, pathOf(existing, [shape]));
    if (rebuilt && rebuilt !== title) {
      return {
        title: rebuilt,
        note: '超过 ' + String(range.max) + ' 字，换成「' + rebuilt + '」',
      };
    }
    let cut = -1;
    for (const ch of ['，', '—', '·', '：', ':', ' ']) cut = Math.max(cut, title.lastIndexOf(ch));
    const candidate = cut >= 2 ? title.slice(0, cut).trim() : title.slice(0, range.max).trim();
    const next = Array.from(candidate).length > range.max ? Array.from(title).slice(0, range.max).join('').trim() : candidate;
    if (next) return { title: next, note: '超过 ' + String(range.max) + ' 字，截短' };
  }

  // 0.8.5：原来这里有一条「同一种句式用满三次就自动重写」的规则，删掉了。
  // 用户选的就是**一种**命名法（「地名与时刻」「单词」…），整批统一是要求，不是毛病；
  // 而自动重写只能靠正则从正文里抽词拼模板（「青石桥，清晨五点」），拼出来语义常偏，
  // 一排开就是同一个模子 —— 用户说的「很人机」有相当一部分是这条规则制造的。
  // 句式节奏上的问题交给提示词（同一命名法内部换措辞、错开字数），不再机械替换模型写的具体观察。

  return { title, note: null };
}

/** 已用标题里每种句式的数量，重写时避开用得最多的 */
function pathOf(existingTitles: string[], avoid: TitleShape[]): Record<TitleShape, number> {
  const counts: Record<TitleShape, number> = {
    numbered: 0,
    place: 0,
    parallel: 0,
    single: 0,
    proper: 0,
    clause: 0,
  };
  for (const item of existingTitles) counts[shapeOf(item)] += 1;
  for (const shape of avoid) counts[shape] += SHAPE_REPEAT_LIMIT;
  return counts;
}

function rebuild(
  title: string,
  ctx: { story?: string; style?: TitleStyle; range: Range; index?: number },
  shapeCounts: Record<TitleShape, number>,
): string | null {
  const story = ctx.story ?? '';
  const order = rebuildOrder(ctx.style);
  // 句式用得越少越优先：地名+时刻用多了就先试单词，反之亦然
  order.sort((a, b) => (shapeCounts[a as TitleShape] ?? 0) - (shapeCounts[b as TitleShape] ?? 0));

  const attempt = (key: (typeof order)[number]): string | null => {
    const built =
      key === 'numbered'
        ? builders.numbered(ctx.index ?? 1)
        : (builders[key] as (s: string) => string | null)(story);
    if (!built) return null;
    if (built.trim() === title.trim()) return null;
    if (!inRange(built, ctx.range)) return null;
    if (looksBland(built) || looksLikeClause(built) || looksLikeSerial(built) || looksLikeTagSoup(built)) return null;
    return built;
  };

  // 1) 先从模型自己写的那句里回收「像名字的」长片段（「光只到了半条街」→「半条街」）。
  //    只收 3 字以上的：两字的片段太泛（「很久」「发白」），那种不如按命名法正着造一个。
  const salvaged = ctx.style === 'symbol' ? null : salvageName(title, ctx.range);
  if (salvaged && titleChars(salvaged) >= 3 && salvaged !== title) return salvaged;

  // 2) 按用户选的命名法正着造一个（编号除外，它永远垫底）
  for (const key of order) {
    if (key === 'numbered') continue;
    const built = attempt(key);
    if (built) return built;
  }
  // 3) 编号兜底
  return attempt('numbered');
}

/**
 * 0.8.5：把标题**真正**塞进用户设的字数区间。
 *
 * 以前只有上限生效（`refineTitle` 里 `title.length > range.max` 才动手），下限从来没人管 ——
 * 用户把区间设成「4–12 字」，拿到一个两个字的词，就会觉得「字数限制没用」。
 * 这里做最后一道收口：
 *   1. 超上限：在逗号/破折号/空格处切；切不出就硬截；
 *   2. 低于下限：先用正文里的锚点（地点、时刻、物名）把标题补成一段可指认的名字，
 *      补不到就换个更长的句式重写，实在不行才原样放行（不硬塞形容词凑字数）。
 */
export function fitTitleToRange(
  title: string,
  ctx: { story?: string; style?: TitleStyle; range: Range; index?: number; existingTitles?: string[] },
): { title: string; note: string | null } {
  const min = Math.max(1, Math.floor(ctx.range.min));
  const max = Math.max(min, Math.floor(ctx.range.max));
  let next = title.trim();
  if (!next) return { title, note: null };

  if (titleChars(next) > max) {
    const chars = Array.from(next);
    let cut = -1;
    // 切点必须落在 max 以内（i 个字 → slice(0,i) 就是 i 个字），
    // 否则「青石桥，清晨五点半，雾还没散」设 6 字会被切到 9 字还超着走。
    for (let i = Math.min(max, chars.length) - 1; i >= Math.max(1, Math.floor(max * 0.45)); i -= 1) {
      const ch = chars[i]!;
      if ('，,、·—：: '.includes(ch)) {
        cut = i;
        break;
      }
    }
    next = cut > 0 ? chars.slice(0, cut).join('').trim() : chars.slice(0, max).join('').trim();
    // 0.8.5：切点后面如果只剩功能词（「雨夜街边的」「桥墩间的」），削掉再交付 —— 残句比短更难看
    next = next.replace(/[的着过把被在与之和还有]+$/, '').trim();
    if (!next) next = chars.slice(0, max).join('').trim();
    if (titleChars(next) < titleChars(title)) {
      return { title: next, note: '超过 ' + String(max) + ' 字，收到 ' + String(titleChars(next)) + ' 字' };
    }
  }

  if (titleChars(next) < min) {
    const before = next;
    // 先试锚点：正文里出现过的地点/时刻/物名，拼成「地名，时刻」或「物名」
    const tokens = storyTokens(ctx.story);
    const extras: string[] = [];
    // 0.8.5：锚点必须是像「名字」的词（≥2 字），单字拼音级碎片拼进去只会更怪。
    if (tokens.time && tokens.time.length >= 2 && !next.includes(tokens.time)) extras.push(tokens.time);
    if (tokens.place && tokens.place.length >= 2 && !next.includes(tokens.place)) extras.push(tokens.place);
    for (const thing of tokens.things) {
      if (thing.length >= 2 && !next.includes(thing)) extras.push(thing);
      if (extras.length >= 3) break;
    }
    // 一个锚点往往不够（「雨，清晨」才 4 字），所以还要试「锚点 + 锚点」的组合，
    // 拼出来仍然是一个能指认的名字，不是形容词堆砌。
    // 0.8.5：连接符只留「，」和「·」—— 之前还有 '' 和空格，会拼出「雨面馆」这种生造词。
    const joiners = ['，', '·'];
    const combos: string[][] = [];
    for (const extra of extras) combos.push([extra]);
    for (let i = 0; i < extras.length; i += 1) {
      for (let j = i + 1; j < extras.length; j += 1) combos.push([extras[i]!, extras[j]!]);
    }
    for (const combo of combos) {
      for (const joiner of joiners) {
        const candidate = next + joiner + combo.join(joiner);
        if (titleChars(candidate) >= min && titleChars(candidate) <= max && !ctx.existingTitles?.includes(candidate)) {
          return { title: candidate, note: '不足 ' + String(min) + ' 字，补成「' + candidate + '」' };
        }
      }
    }
    // 再试重写一个更长的句式（地名 + 时刻、并置）
    const rebuilt = rebuild(before, { story: ctx.story, style: ctx.style, range: { min, max }, index: ctx.index }, pathOf(ctx.existingTitles ?? [], []));
    if (rebuilt && titleChars(rebuilt) >= min && titleChars(rebuilt) <= max) {
      return { title: rebuilt, note: '不足 ' + String(min) + ' 字，换成「' + rebuilt + '」' };
    }
    return { title: next, note: null };
  }

  // 最后一道：交付的标题不能是车牌/型号/参数（下限分支可能拼出锚点，也不能是「ISO 3200」）
  if (shapeOf(next) !== 'numbered' && looksLikeSerial(next)) {
    const rebuilt = rebuild(next, { story: ctx.story, style: ctx.style, range: { min, max }, index: ctx.index }, pathOf(ctx.existingTitles ?? [], []));
    if (rebuilt && titleChars(rebuilt) >= min && titleChars(rebuilt) <= max) {
      return { title: rebuilt, note: '标题是车牌/型号/参数，换成「' + rebuilt + '」' };
    }
  }

  return { title: next, note: null };
}

/**
 * 0.8.5：车牌、车型、设备参数、纯编号 —— 这些东西印在物件上，不是作品的名字。
 * 用户拿一张车的照片，模型交了「粤B·8Z123」当标题：字数、句式都对，但那是一块铁皮上的字。
 * 这条判定用在两处：模型交来的标题（refineTitle）与本地拼出来的候选（rebuild/回收）都要过。
 * 注意别误伤合法的年份地名（「1978，汉口」带中文，放过）。
 */
const PLATE_RE = /[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领警学][A-Z][·・\-]?[A-Z0-9]{4,6}/i;
const PARAM_RE = /\b(?:iso\s*\d+|f\s*\/?\s*\d+(?:\.\d+)?|\d+\s*\/\s*\d+\s*s)\b/i;

export function looksLikeSerial(title: string): boolean {
  const t = title.trim();
  if (!t) return false;
  if (PLATE_RE.test(t)) return true;
  if (PARAM_RE.test(t)) return true;
  const digits = (t.match(/\d/g) ?? []).length;
  const latin = (t.match(/[A-Za-z]/g) ?? []).length;
  const hasCjk = /[\u4e00-\u9fa5]/.test(t);
  // 纯型号 / 纯编号（X5、E300L、A7L）：没有中文、字母数字混排
  if (!hasCjk && latin > 0 && digits > 0) return true;
  // 数字太多的「标题」（编号、序列）：六位以上基本是流水号/时间戳，不是名字。
  // 四位数字带中文的放过（「1978，汉口」是好标题）。
  if (digits >= 6) return true;
  return false;
}

/** 标题按字算（Array.from），与故事长度一致 */
export function looksLikeTagSoup(title: string): boolean {
  const t = title.trim();
  if (!t) return false;
  // 「雨夜·街头·霓虹」「雨夜 街头 霓虹」这类：三段以上、每段都短、没有谓词 ——
  // 模型把照片的标签词直接串起来当标题，读起来像搜索关键词，不像作品名。
  const segs = t.split(/[·・,，、/\s]+/).filter(Boolean);
  if (segs.length < 3) return false;
  const short = segs.filter((s) => titleChars(s) <= 4).length;
  if (short < segs.length) return false;
  return true;
}

function titleChars(text: string): number {
  return Array.from(text.replace(/\s+/g, '')).length;
}
