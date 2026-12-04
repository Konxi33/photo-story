// src/lib/ai/polish.ts
// 文案的确定性收尾（0.7.5）。
//
// 为什么要有这一层：提示词只能「要求」模型，拦不住它偶尔漏出来的模板腔。
// 每次重新生成都花钱，用户也不可能一条条手改标题，所以把**能机械判定**的毛病
// 在这里直接修掉：多余引号、标题里的句号、半角标点、「仿佛」这类软词、
// 「进行＋动词」这种公文腔、开头的「在这张照片里」、结尾的感叹号。
//
// 这一层只做保守修改：删掉、替换、统一标点。不改写内容，不新增信息。
// 同一批照片的标题去重也在这里（标题撞车是最容易被看出来的破绽）。

import type { PhotoAnalysis, StoryLength, TitleStyle } from '@/types/domain';
import { fitTitleToRange, refineTitle } from '@/lib/ai/title-doctor';
import { countStoryChars, fitStoryToRange } from '@/lib/ai/story-length';
import { getStoryLength } from '@/config/styles';

/** 单个分析结果的收尾报告，方便开发时看「到底改了什么」 */
export interface PolishNote {
  field: 'title' | 'story' | 'mood' | 'alt' | 'bullets';
  from: string;
  to: string;
  reason: string;
}

export interface PolishResult {
  analysis: PhotoAnalysis;
  notes: PolishNote[];
}

/* ------------------------------- 词表 ------------------------------- */

/** 出现在标题里就等于「AI 标题」的词，直接剔除 */
const TITLE_POISON = [
  '时光',
  '岁月',
  '静好',
  '流年',
  '光影',
  '刹那',
  '温柔',
  '治愈',
  '小确幸',
  '人间烟火',
  '诗意',
  '之美',
  '之间',
  '远方',
  '答案',
  // 0.8.1：赛事图注里几乎不出现的「摄影腔」形容词，正是「像 AI 写的」的第一信号
  '氛围感',
  '氛围',
  '高级感',
  '电影感',
  '静谧',
  '治愈系',
  '喧嚣',
  '斑驳',
  '斑斓',
  '缱绻',
  '呢喃',
  '浅吟',
];

/** 软词替换：这些词一出现，句子立刻变「文案」。能做等义替换的就替换。 */
const SOFT_REPLACEMENTS: [RegExp, string][] = [
  [/仿佛/g, '像'],
  [/宛如/g, '像'],
  [/犹如/g, '像'],
  [/似乎有点/g, '有点'],
  [/不禁让人想起/g, '让人想起'],
  [/不由得/g, ''],
  [/让人不禁/g, '让人'],
  [/在这一瞬间/g, '那一会儿'],
  [/这一刻/g, '这会儿'],
  [/定格了/g, '停住了'],
  [/定格在/g, '停在'],
  [/定格/g, '停住'],
];

/** 公文腔 / AI 结构词：整段删掉比替换好，因为它们几乎总是废句的起手 */
const CLICHE_PHRASES = [
  '值得一提的是',
  '不容忽视的是',
  '不难发现',
  '可以看出',
  '整体来看',
  '总的来说',
  '综上所述',
  '给人一种',
];

/** 句首的「报幕词」，删掉直接从具体东西写起 */
/**
 * 构图分析的起笔：「从左下角切上来」「从画面左下角升上来」「斜线压住画面」「占据右下」。
 * 这是摄影点评，不是写作 —— 读者一眼看出是机器在应付（0.8.10 真机 20 篇里 6 篇这么开头）。
 * 提示词已经明令禁止，这里再兜一层：第一篇要是构图腔，就整句摘掉，从第二句起读。
 */
const COMPOSITION_OPENING =
  /^(?:从|由)?(?:画面)?(?:的)?(?:左|右|上|下|中|中心|中央|正中|前景|背景|远处|近处)[^。！？]{0,30}(?:切|升|压|斜|延|掠|横|竖|贯|划|铺|拉|推|框|占|分|留)/;

/** 第一句是不是在讲构图 */
export function isCompositionOpening(sentence: string): boolean {
  const s = sentence.trim();
  if (!s) return false;
  if (COMPOSITION_OPENING.test(s)) return true;
  // 「斜线」「构图」「三分法」「对角线」这类词出现在第一句里，几乎必然是点评腔
  return /(斜线|对角线|三分法|构图|画面中央|画面中心|占据画面|充满画面)/.test(s) && s.length < 40;
}

/**
 * 0.8.10：这句是不是在写「拍摄过程」。
 *
 * 真机 20 张里出现过：「我在原地站了一会儿，等一辆过路的车走远，才按快门」
 * 「我退了两步，把两座塔都收进框」「我退到井壁才把整个圆收进画面，取景框下沿还留着一截栏杆」。
 * 这类句子写的是摄影者的跑位，既不是画面里的事，也不给读者任何东西 —— 是图注里最响的机器味。
 * 判据收得很紧，避免误伤正常叙述（「他把烟按在栏杆上」不是拍摄过程）。
 */
const PHOTO_PROCESS = [
  /按(?:下|了)?快门/,
  /快门(?:声|响|咔)/,
  /退(?:了)?[一两二三四五六七八九十几]{0,3}步/,
  /(?:蹲|跪|趴|踮)[了下来着]*[^。！？]{0,6}(?:拍|按|取|等)/,
  /举起相机|端起相机|放下相机/,
  /(?:收|装|放)进(?:画面|框|取景框|镜头)/,
  /取景框|取景器/,
  /把[^。！？]{0,12}收进/,
  /镜头(?:往前|往后|拉近|推近|压低|抬高)/,
  /等[^。！？]{0,12}才(?:按|拍)/,
  /才按(?:下)?(?:快门)?。?$/,
];

export function isPhotoProcess(sentence: string): boolean {
  const s = sentence.trim();
  if (!s) return false;
  if (PHOTO_PROCESS.some((re) => re.test(s))) return true;
  // 「我」+ 拍摄动作的组合：主语是我、谓语是拍/等/挪/站了很久 —— 也是跑位叙述
  return /^我[^。！？]{0,6}(?:站|等|退|蹲|挪|绕|换|调|对焦|构图)/.test(s) && /(拍|快门|画框|取景)/.test(s);
}

const OPENING_BOILERPLATE = [
  '在这张照片里，',
  '在这张照片中，',
  '这张照片里，',
  '这张照片中，',
  '在这张作品中，',
  '画面中，',
  '画面里，',
  '照片中，',
  '在这里，',
  '在这里',
];

/* ------------------------------ 工具函数 ------------------------------ */

const HALF_TO_FULL: [RegExp, string][] = [
  [/,/g, '，'],
  [/;/g, '；'],
  [/:/g, '：'],
  [/\?/g, '？'],
  [/\b!/g, '！'],
];

const collapse = (text: string): string => text.replace(/[ \t\u00a0]+/g, ' ').trim();

/** 统一中文标点：半角逗号/分号/冒号/问号转全角，去掉感叹号（图注不用感叹号） */
function unifyPunctuation(text: string): string {
  let out = text;
  for (const [pattern, replacement] of HALF_TO_FULL) out = out.replace(pattern, replacement);
  out = out.replace(/！+/g, '。');
  out = out.replace(/\.{3,}/g, '……');
  out = out.replace(/。{2,}/g, '。');
  out = out.replace(/，，+/g, '，');
  out = out.replace(/、{2,}/g, '、');
  out = out.replace(/[，、]{1,}。/g, '。');
  // 括号里空了就删掉
  out = out.replace(/（\s*）/g, '').replace(/\(\s*\)/g, '');
  return out;
}

/* ------------------------------- 标题 ------------------------------- */

/**
 * 标题收尾：去引号书名号、去标点、去毒词、压到 4–10 字。
 * 压长度时优先在标点处断，其次在「的」前断，实在不行才硬截。
 *
 * 坑（0.7.5 实测）：「《时光里的温柔》」剔掉「时光」「温柔」后只剩一个「里」——
 * 毒词剔完必须校验结果是否还像标题，太短就从正文里捞一个具体物名兜底，
 * 绝不能把「里」「的」这种残渣当标题交出去。
 */
/**
 * 0.8.1：有些命名法本来就要「只有一个词」——「单词」交的是「盐」「守夜人」，
 * 「无题/编号」交的是「无题 No.04」。这时不能再跑到具标签检查里去把它们换成一句描述，
 * 否则刚拿到的单词标题会被改回「刚拧干的抹布」那种散文句。
 */
/**
 * 0.9.0：命名法收成五种后，允许「一个词就交」的是 `scene`（地名、渡口、1978，汉口）
 * 和 `symbol`（无题 No.04）。旧的「单词」命名法并进 `scene` 了，所以这一条跟着过去。
 * 注意它只保护**单个词**：带「的」的道具标签（「蓝牌的车」）照样要治。
 */
function allowsBareNoun(style?: TitleStyle): boolean {
  return style === 'scene' || style === 'symbol';
}

export function polishTitle(
  raw: string,
  hints: { story?: string; titleStyle?: TitleStyle; maxLength?: number } = {},
): { title: string; notes: PolishNote[] } {
  const notes: PolishNote[] = [];
  const original = collapse(raw);
  const cap = Math.min(24, Math.max(2, hints.maxLength ?? 14));

  let title = original
    .replace(/^[《〈「『"“'']+/, '')
    .replace(/[》〉」』"”'']+$/, '')
    // 0.8.1：标题允许「·」「—」「：」与空格（「香豌豆—友谊」「无题 No.04」），
    // 这些是赛事命名法的一部分，不能当句读删掉；只清句子级的标点。
    .replace(/[。；！？…]+/g, '')
    .replace(/、+/g, ' ')
    .replace(/，{2,}/g, '，')
    .replace(/^[，\s]+|[，\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (title !== original) {
    notes.push({ field: 'title', from: original, to: title, reason: '去掉引号与句读' });
  }

  let touched = false;
  for (const word of TITLE_POISON) {
    if (title.includes(word)) {
      const before = title;
      title = title.replace(new RegExp(word, 'g'), '');
      touched = true;
      notes.push({ field: 'title', from: before, to: title, reason: '剔除空泛词「' + word + '」' });
    }
  }

  // 只在「刚剔过词」的时候清理接缝处的连接字（「时光里的温柔」→「里」）。
  // 没剔过词的标题一个字都不能动：「副驾驶的空位」里的「的」是标题的一部分。
  if (touched) {
    title = title.replace(/^[的之里中在与和]+|[的之里中在与和]+$/g, '').trim();
  }

  // 0.8.5：这里只认命名法里的分隔符（，—·：空格）。以前还会在「的」处断，
  // 把「雨夜街边的面馆灯箱还亮着最后一盏」切成「雨夜街边」这种残句，再被补齐成
  // 「雨夜街边，傍晚」——两段拼出来的东西谁都不认识。超长又没有分隔符的，原样放行，
  // 交给 title-doctor 按用户选的命名法重造（那边会从正文里取地名/时刻/物名）。
  if (title.length > cap) {
    const cut = Math.max(
      title.lastIndexOf('，'),
      title.lastIndexOf('—'),
      title.lastIndexOf('·'),
      title.lastIndexOf('：'),
      title.lastIndexOf(' '),
    );
    // 没有分隔符可断时仍要守住上限（这是对排版的硬承诺），按字数硬截；
    // 截出来的残句由 title-doctor 接着判「像不像句子」并按命名法重造。
    const next =
      cut >= 2 ? title.slice(0, cut).trim() : Array.from(title).slice(0, cap).join('').trim();
    if (next.length >= 2) {
      notes.push({ field: 'title', from: title, to: next, reason: '超过 ' + String(cap) + ' 字' });
      title = next;
    }
  }

  // 剔词剔空了，或只剩一两个字：从正文里捞一个具体物名当标题。
  // 0.8.0：只有「确实动过这个标题」才补位 —— 原来无条件在 <4 字时补，
  // 把「空椅」这种本来就成立的短标题也换成了正文里的半截从句。
  // 0.8.2 补丁：上限比 4 还小的范围（比如 2–3 字）不许补位，否则必然超范围。
  if (title.length < 4 && cap >= 4 && hints.story && (touched || title !== original)) {
    const rescued = rescueTitleFromStory(hints.story);
    if (rescued) {
      notes.push({ field: 'title', from: original, to: rescued, reason: '剔词后不成词，改从正文取物名' });
      title = rescued;
    }
  }

  // 0.7.6：道具标签式标题（「蓝牌的车」「副驾驶的玩偶」）就地换掉 ——
  // 这类标题只把画面里一件东西念了名字，既没时辰也没动作，换到任何照片上都成立。
  // 0.8.1：「无题/编号」这种命名法本来就要一个词（「盐」「守夜人」「无题 No.04」），
  // 不能再按道具标签去改，否则刚做出来的单词标题会被换成一句描述。
  // 0.9.0：豁免只给**单个词**，带「的」的 X 的 Y 结构在 `scene` 下也一样要治。
  if (!(allowsBareNoun(hints.titleStyle) && !title.includes('的')) && isPropLabelTitle(title)) {
    const derived = hints.story ? deriveSceneTitle(hints.story) : null;
    if (derived && derived !== title) {
      notes.push({ field: 'title', from: title, to: derived, reason: '道具标签式标题，改从正文取局面' });
      title = derived;
    } else {
      notes.push({ field: 'title', from: title, to: title, reason: '道具标签式标题（正文里没找到可用的局面句，建议重生成）' });
    }
  }

  title = title.trim();
  if (title.length === 0) {
    notes.push({ field: 'title', from: original, to: '未命名', reason: '清空后为空' });
    title = '未命名';
  }

  return { title, notes };
}

/* ------------------- 标题体检：挡住「道具标签」式标题 ------------------- */

/**
 * 0.7.6 的核心修复。
 *
 * 用户给的例子：「一辆车的照片，画面里有蓝牌，标题就成了『蓝牌的车』；
 * 车里有个玩偶，标题���是『副驾驶的玩偶』」。这类标题的共同点是：
 * **把画面里的一件道具念了一遍名字**，换到任何一张拍到它的照片上都成立，
 * 既不告诉你这是什么时候、也不告诉你这帧在干什么。
 *
 * 提示词已经改成「先看局面再落笔」，但模型仍会偶尔漏出来，所以这里再加一道机械判定：
 * 判成道具标签就地从正文里取一句「局面」当标题。
 */

/** 道具词：出现在标题里、又没有局面词陪同时，判定为「只报了个名字」 */
const PROP_NOUNS = [
  '车', '汽车', '轿车', '卡车', '货车', '摩托', '电动车', '自行车', '轮胎', '轮毂',
  '蓝牌', '黄牌', '绿牌', '车牌', '号牌', '挡风玻璃', '车窗', '天窗', '雨刷', '后视镜',
  '方向盘', '座椅', '坐垫', '安全带', '挡把', '仪表盘', '后备箱', '副驾驶',
  '玩偶', '公仔', '挂件', '摆件', '娃娃',
  '招牌', '牌子', '灯笼', '电线杆', '路灯', '红灯', '路牌', '垃圾桶', '栏杆',
  '桌子', '椅子', '凳子', '杯子', '碗', '盘子', '瓶子', '罐子', '盒子', '袋子',
  '花', '草', '树', '树叶', '天空', '云', '猫', '狗', '鸟',
  '门', '窗', '台阶', '地板', '墙', '砖', '铁皮', '绳子', '衣架', '摊子',
];

/** 局面词：时辰、天气、光、距离、位置、动作时态、数量 —— 有它就不算「只报名字」 */
const SCENE_WORDS = /[光晚早夜午点天雨风雪雾晴阴云空影前后来去回走到过还没正刚在半两三一几满剩空静动停挂放坐站靠穿亮暗黑浅深远近上下里外旁边中间内外]/;

/** 判定：这个标题是不是「某件道具的名字」 */
export function isPropLabelTitle(raw: string): boolean {
  const t = raw.replace(/[^\u4e00-\u9fa5]/g, '');
  if (t.length < 2) return false;

  // 形如「X 的 Y」：后半是道具，或前半是道具，且全篇没有局面词
  const m = t.match(/^(.{1,5})的(.{1,6})$/);
  if (m) {
    const [, head, tail] = m;
    const propInTail = PROP_NOUNS.some((p) => tail.includes(p));
    const propInHead = PROP_NOUNS.some((p) => head.includes(p));
    if ((propInTail || propInHead) && !SCENE_WORDS.test(t)) return true;
    // 「蓝牌的车」这种：前半是道具的局部（蓝牌），后半是道具，两边都没局面
    if (propInTail && propInHead) return true;
  }

  // 纯道具名：短、以道具收尾、且完全没有局面词（「方向盘」「玩偶」）
  if (t.length <= 6 && !SCENE_WORDS.test(t) && PROP_NOUNS.some((p) => t.endsWith(p))) return true;

  // 0.7.6：「路边的电线杆」「桌上一只杯子」——看着有位置词，其实还是给东西点名。
  // 判据：以道具收尾，且全篇没有一处局面细节（灯/亮/暗/雨/夜/没/还/正/刚…）。
  const endsWithProp = PROP_NOUNS.some((p) => t.endsWith(p));
  const hasSceneDetail = /灯|亮|暗|湿|潮|雨|雪|风|雾|夜|早|晚|点|半|没|还|正|刚|空|静|动|冷|热|光/.test(t);
  if (endsWithProp && !hasSceneDetail) return true;

  return false;
}

/**
 * 从正文里取一句「局面」当标题：优先带时态/动作/位置的短句，
 * 其次带时辰天气的，最后才是任意短句。只取 4–10 字，取不到就返回 null。
 */
export function deriveSceneTitle(story: string, avoid: string[] = []): string | null {
  const clauses = story
    .split(/[，。；：、？！]/)
    .map((part) => part.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').trim())
    .filter((part) => part.length >= 4 && part.length <= 12);
  if (clauses.length === 0) return null;

  const score = (clause: string): number => {
    let s = 0;
    if (SCENE_WORDS.test(clause)) s += 3;
    if (/没|还|正|刚|要|在|过|了|着/.test(clause)) s += 2;
    if (/光|晚|早|夜|雨|风|雾|雪|点|半/.test(clause)) s += 2;
    // 带灯 / 亮 / 暗 / 湿 这类「空气感」的句子最像标题
    if (/灯|亮|暗|湿|潮|冷|热|空/.test(clause)) s += 1;
    // 越短越像标题：4–8 字最合适，超过 10 字直接压
    if (clause.length <= 8) s += 2;
    else if (clause.length > 10) s -= 3;
    // 道具越多越不像「局面」：每出现一个道具扣 2 分
    const propCount = PROP_NOUNS.filter((p) => clause.includes(p)).length;
    s -= propCount * 2;
    return s;
  };

  const ranked = clauses
    .map((clause) => ({ clause, s: score(clause) }))
    .sort((a, b) => b.s - a.s);

  // 逐个试，交出去的第一个必须自己能过体检（不能再造出一个「道具标签」）
  for (const candidate of ranked) {
    if (candidate.s <= 0) break;
    // 不能用 trimNounTail：那会把「车灯还亮着」的「着」当尾巴剥掉，读起来就断了
    let out = candidate.clause.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
    if (out.length > 10) {
      const cut = Math.max(out.lastIndexOf('的'));
      out = cut >= 4 ? out.slice(0, cut) : out.slice(0, 10);
    }
    out = out.replace(/^[的之里中在与和]+|[的之里中在与和]+$/g, '').trim();
    if (out.length < 4 || isPropLabelTitle(out)) continue;
    if (!looksLikeTitleChunk(out)) continue;
    if (!SCENE_WORDS.test(out)) continue;
    // 同批里已经用过的局面句就不再交，避免两页同一个标题
    if (avoid.some((t) => isNearDuplicate(t, out))) continue;
    return out;
  }
  return null;
}

/** 单个标题的体检结果（给界面「标题体检」与测试用） */
export function assessTitle(raw: string): { ok: boolean; reason: string | null } {
  const t = collapse(raw).replace(/[。，、；：！？…—·"'“”《》「」]/g, '');
  if (t.length < 4) return { ok: false, reason: '太短（少于 4 字）' };
  if (t.length > 10) return { ok: false, reason: '太长（超过 10 字）' };
  if (/^的|的$/.test(t)) return { ok: false, reason: '以「的」开头或收尾' };
  if (isPropLabelTitle(t)) return { ok: false, reason: '只是道具的名字，没写这帧的局面' };
  if (!SCENE_WORDS.test(t)) return { ok: false, reason: '通篇没有时辰、天气、距离或动作' };
  return { ok: true, reason: null };
}

const STOP_CHUNKS = new Set(['一个', '这个', '那个', '这里', '那里', '什么', '很多', '时候', '之后', '然后']);
const TAIL_NOISE = /(洒在|落在|停在|挂在|放在|走在|站在|坐在|看着|笑着|走了|来了|很好|不错|很美)+$/;
/** 名词短语后面粘上的动词/助词尾巴，逐字剥到干净为止 */
const TAIL_VERB = /[在着过了是很好洒落停挂放走站坐看笑照吹飘擦堆摆]+$/;

/**
 * 0.8.0：从正文里捞标题时的成句体检。
 *
 * 之前只筛「4–10 字、不含道具」，捞出来的常是半截从句 —— 实测出现过
 * 「压着它的还是那块」这种把「压着它的还是那块石头」拦腰截断的结果，
 * 当标题比原来的好标题还糟。这里把代词、连接词与「的/了/着/是」收尾一律挡掉。
 */
const CLAUSE_BAN = /(它|他|她|我|你|这|那|其|还是|就是|只是|也是|都是|但是|因为|所以|不过|而且)/;
const CLAUSE_TAIL_BAN = /[的了着是在和与把被还也都就才又很更最]$/;

function looksLikeTitleChunk(text: string): boolean {
  const t = text.trim();
  if (t.length < 2 || t.length > 10) return false;
  if (CLAUSE_BAN.test(t)) return false;
  if (CLAUSE_TAIL_BAN.test(t)) return false;
  return true;
}

function trimNounTail(text: string): string {
  let out = text.replace(TAIL_NOISE, '');
  for (let i = 0; i < 4; i += 1) {
    const next = out.replace(TAIL_VERB, '');
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * 从正文里挑一个像「物名」的 4–10 字块当标题。
 * 优先级：偏正短语（X的Y）> 去掉动词尾巴的短句。
 * 只收名词性的东西 —— 「夕阳的余晖洒在」这种半截句子当标题最难看。
 */
function rescueTitleFromStory(story: string): string | null {
  const clauses = story
    .split(/[、，；：]/)
    .map((part) => part.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').trim())
    .filter((part) => part.length >= 2);

  let fallback: string | null = null;
  for (const clause of clauses) {
    const phrase = clause.match(/[\u4e00-\u9fa5]{2,4}的[\u4e00-\u9fa5]{2,4}/)?.[0];
    const clean = phrase ? trimNounTail(phrase) : '';
    if (clean.length >= 4 && clean.length <= 10 && looksLikeTitleChunk(clean)) return clean;

    const trimmed = trimNounTail(clause);
    if (
      trimmed.length >= 4 &&
      trimmed.length <= 10 &&
      !STOP_CHUNKS.has(trimmed) &&
      looksLikeTitleChunk(trimmed) &&
      !fallback
    ) {
      fallback = trimmed;
    }
  }
  return fallback;
}

/* ------------------------------- 正文 ------------------------------- */

/** 正文收尾：删报幕词、换软词、删废句、统一标点、保证结尾是句号 */
export function polishStory(raw: string): { story: string; notes: PolishNote[] } {
  const notes: PolishNote[] = [];
  const original = collapse(raw);
  let story = original;

  for (const prefix of OPENING_BOILERPLATE) {
    if (story.startsWith(prefix)) {
      story = story.slice(prefix.length);
      notes.push({ field: 'story', from: original, to: story, reason: '去掉开头的报幕词' });
      break;
    }
  }

  for (const [pattern, replacement] of SOFT_REPLACEMENTS) {
    if (pattern.test(story)) {
      story = story.replace(pattern, replacement);
      notes.push({ field: 'story', from: original, to: story, reason: '软化词替换' });
      pattern.lastIndex = 0;
    }
  }

  // 万能抒情词在正文里不留：它们几乎总是形容词位置上的填充物（「时光的美好」「岁月的痕迹」）
  const beforePoison = story;
  story = story
    .replace(/(时光|岁月|流年|光阴)的/g, '')
    .replace(/(时光|岁月|流年|光阴|治愈|氛围感|高级感|故事感)/g, '');
  if (story !== beforePoison) {
    notes.push({ field: 'story', from: beforePoison, to: story, reason: '删掉万能抒情词' });
  }

  for (const phrase of CLICHE_PHRASES) {
    if (!story.includes(phrase)) continue;
    const before = story;
    // 只摘掉套话本身，不整句删 —— 整句删会把「值得一提的是，画面里的车流很多」
    // 这种句子连着事实一起删掉，实测能删成空字符串。
    story = story.replace(new RegExp(phrase + '[是，,]{0,2}', 'g'), '');
    notes.push({ field: 'story', from: before, to: story, reason: '删掉套话「' + phrase + '」' });
  }

  // 0.8.10：把构图分析的起笔摘掉（提示词已禁，模型偶尔还会写）
  const sentences = story.split(/(?<=[。！？])/).map((s) => s.trim()).filter(Boolean);
  let droppedComposition = 0;
  while (sentences.length > 1 && isCompositionOpening(sentences[0]!)) {
    sentences.shift();
    droppedComposition += 1;
  }
  if (droppedComposition > 0) {
    story = sentences.join('');
    notes.push({
      field: 'story',
      from: original,
      to: story,
      reason: `去掉开头的构图分析（${String(droppedComposition)} 句）`,
    });
  }

  // 0.8.10：拍摄过程的句子整句删掉 —— 获奖图注从不写「我在拍」。
  // 提示词 v15 已禁，但模型仍会写「我退了两步把两座塔收进框」「我在原地站了一会儿，
  // 等一辆过路的车走远，才按快门」，这类句子既不是画面也不给信息，是最响的机器味。
  const body = story.split(/(?<=[。！？])/).map((s) => s.trim()).filter(Boolean);
  const withoutShooting = body.filter((s) => !isPhotoProcess(s));
  if (withoutShooting.length >= 2 && withoutShooting.length !== body.length) {
    story = withoutShooting.join('');
    notes.push({
      field: 'story',
      from: original,
      to: story,
      reason: `删掉拍摄过程叙述（${String(body.length - withoutShooting.length)} 句）`,
    });
  }

  // 摘完套话后可能留下残句（「，画面里的车流很多」），清掉开头的标点与短残句
  story = story.replace(/^[，、；。]+/, '');
  const kept = story
    .split('。')
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
  if (kept.length > 0) story = kept.join('。') + '。';
  else return { story: unifyPunctuation(original.replace(/\s+/g, '')).trim(), notes };

  // 「进行拍摄」「进行观察」→「拍摄」「观察」
  story = story.replace(/进行([\u4e00-\u9fa5]{2})/g, '$1');
  story = unifyPunctuation(story);
  story = story.replace(/\s+/g, '');

  if (story.length > 0 && !/[。？！…]$/.test(story)) story += '。';

  return { story: story.trim(), notes };
}

/* ------------------------------- 条目 ------------------------------- */

/** 列表项（为什么好看 / 建议）：去尾部标点与多余空格，超长截断 */
export function polishBullets(items: string[] | undefined, limit: number): string[] {
  const out: string[] = [];
  for (const raw of items ?? []) {
    const text = collapse(raw).replace(/[。；;，,]+$/, '');
    if (!text) continue;
    out.push(text.length > limit ? text.slice(0, limit) : text);
  }
  return out;
}

/* ------------------------------- 汇总 ------------------------------- */

export interface PolishOptions {
  /** 同批已用过的标题，用来避免重名与近义改写 */
  usedTitles?: string[];
  /** 本次的标题命名法：单词 / 无题编号 这两种要放行「只有一个词」 */
  titleStyle?: TitleStyle;
  /**
   * 0.8.2 补丁：用户在设置里定的标题字数范围。
   * 0.8.5：min 也真正生效了（`fitTitleToRange` 会用正文锚点补到下限），
   * 不再只是「交给提示词」。
   */
  titleRange?: { min: number; max: number };
  /**
   * 0.8.5：故事长度（短/中/长）。以前只写进提示词，模型超长就超长 ——
   * 现在本地按句裁剪到区间内（`fitStoryToRange`），导出的版式才不会被正文撑爆。
   */
  storyLength?: StoryLength;
}

/**
 * 判断两个标题是否「太像」：完全相等、去掉标点后相等，或是一长一短的包含关系。
 *
 * 0.8.0：原来要求被包含的那一方至少 3 个字，于是两字标题完全逃过去重
 * （「空椅」与「一把空椅」被当成两个不同标题）。中文两字标题很常见，
 * 现在只要「短的 ≥2 字、长的比短的多不超过 2 字」就判重。
 */
export function isNearDuplicate(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 3 && long.includes(short)) return true;
  if (short.length >= 2 && long.includes(short) && long.length - short.length <= 2) return true;
  return false;
}

/**
 * 最后一道工序：修标题、修正文、修列表，并处理同批标题重复。
 * 标题撞车时不再重命名（模型没给候选，硬编一个反而更假），
 * 而是在标题后落一个画面性质的后缀，如「（第二张）」不合适——
 * 所以这里只做「换一个不重复的短后缀」：取正文里第一个具体物名。
 */
export function polishAnalysis(analysis: PhotoAnalysis, options: PolishOptions = {}): PolishResult {
  const notes: PolishNote[] = [];

  // 先修正文，再修标题：标题剔词剔空了要从「已修正的正文」里捞物名，
  // 用原始正文会把「在这张照片中」这种报幕词捞成标题。
  const storyResult = polishStory(analysis.story);
  notes.push(...storyResult.notes);

  // 0.8.5：故事长度本地收口。
  // 设置里选「短（80–120 字）」，模型写 260 字也照单全收过 —— 用户设了等于没设，
  // 导出的 PDF 里正文格被撑爆、Word 里图片和配文被挤到两页。这里按句裁到区间内。
  const storyRange = getStoryLength(options.storyLength);
  const fittedStory = fitStoryToRange(storyResult.story, { min: storyRange.min, max: storyRange.max });
  if (fittedStory.trimmed) {
    notes.push({
      field: 'story',
      from: storyResult.story,
      to: fittedStory.text,
      reason:
        '超过 ' + String(storyRange.max) + ' 字（' + storyRange.label + '），按句收到 ' +
        String(countStoryChars(fittedStory.text)) + ' 字',
    });
    storyResult.story = fittedStory.text;
  }

  const titleResult = polishTitle(analysis.title, {
    story: storyResult.story,
    titleStyle: options.titleStyle,
    maxLength: options.titleRange?.max,
  });
  notes.push(...titleResult.notes);
  let title = titleResult.title;

  const used = options.usedTitles ?? [];
  if (used.some((t) => isNearDuplicate(t, title))) {
    const before = title;
    // 先从正文里再取一句别的局面，实在没有才用序数兜底
    const altScene = deriveSceneTitle(storyResult.story, [...used, title]);
    const body = analysis.story ?? '';
    const candidate = body.match(/[\u4e00-\u9fa5]{2,4}(?=[，。、]|$)/)?.[0];
    title =
      altScene ??
      (candidate && !used.some((t) => isNearDuplicate(t, candidate)) ? candidate : `${title}·二`);
    notes.push({ field: 'title', from: before, to: title, reason: '同批重名' });
  }

  // 0.8.2 补丁：最后过一遍「标题大夫」——判句子感、判句式撞车、按用户定的字数范围收口。
  // 提示词治不住「刚拧干的抹布」「压着它的还是那块」这类句子，所以在这一层换成
  // 赛事命名的构件（地名+时刻 / 单词 / 编号 / 并置），且只用这张照片正文里出现过的词。
  const refined = refineTitle(title, {
    story: storyResult.story,
    style: options.titleStyle,
    range: {
      min: options.titleRange?.min ?? 1,
      max: options.titleRange?.max ?? 14,
    },
    index: used.length + 1,
    existingTitles: used,
  });
  if (refined.title !== title) {
    notes.push({
      field: 'title',
      from: title,
      to: refined.title,
      reason: refined.note ?? '换了一种句式',
    });
    title = refined.title;
  }

  // 0.8.5：最后再核一次字数区间 —— 上面每一步都可能把标题改长或改短
  // （重写句式、补锚点、换名），用户设的 4–12 字必须真的落在里面。
  const ranged = fitTitleToRange(title, {
    story: storyResult.story,
    style: options.titleStyle,
    range: { min: options.titleRange?.min ?? 1, max: options.titleRange?.max ?? 14 },
    index: used.length + 1,
    existingTitles: used,
  });
  if (ranged.title !== title) {
    notes.push({
      field: 'title',
      from: title,
      to: ranged.title,
      reason: ranged.note ?? '按设定的字数收口',
    });
    title = ranged.title;
  }

  const mood = collapse(analysis.mood)
    .split(/[、,，/\s]+/)
    .filter(Boolean)
    .slice(0, 4)
    .join('·');

  const alt = collapse(analysis.alt).replace(/[。；;]+$/, '');

  return {
    analysis: {
      ...analysis,
      title,
      story: storyResult.story,
      mood,
      alt,
      whyGood: polishBullets(analysis.whyGood, 24),
      improve: polishBullets(analysis.improve, 24),
      imitate: polishBullets(analysis.imitate, 24),
      scoreAdvice: polishBullets(analysis.scoreAdvice, 28),
      tags: (analysis.tags ?? [])
        .map((t) => collapse(t).replace(/^#/, ''))
        .filter(Boolean)
        .slice(0, 6),
    },
    notes,
  };
}

/** 只跑一遍检查、不改写：给「文案体检」之类的界面功能用 */
export function scanTextQuality(text: string): { score: number; issues: string[] } {
  const issues: string[] = [];
  if (/仿佛|似乎|宛如|犹如/.test(text)) issues.push('出现软词（仿佛/似乎/宛如）');
  if (/进行[\u4e00-\u9fa5]{2}/.test(text)) issues.push('出现「进行＋动词」');
  if (/值得一提的是|不难发现|整体来看|可以看出/.test(text)) issues.push('出现套话');
  if (/！/.test(text)) issues.push('用了感叹号');
  if (/时光|岁月|治愈|氛围感|高级感/.test(text)) issues.push('出现万能抒情词');
  if (/^在这张照片|^画面中/.test(text)) issues.push('以报幕词开头');
  const sentences = text.split(/[。？！]/).filter((s) => s.trim().length > 0);
  if (sentences.length >= 3) {
    const lengths = sentences.map((s) => s.length);
    if (Math.max(...lengths) - Math.min(...lengths) < 6) issues.push('句子长度太均匀');
  }
  return { score: Math.max(0, 100 - issues.length * 15), issues };
}
