// src/lib/changelog-view.ts
// 0.8.9：更新日志分级。
// 数据层（src/config/changelogs.ts）只有 string[]，没有「主次」字段；
// 这里把它推断成 { highlights, details } 两组，让页面能「先给要点、细节按需展开」。
//
// 规则顺序（先精确、后推断）：
//   1. 显式标注优先：以「【要点】」开头（或整条被 **…** 包住）→ 要点；以「【细节】」开头 → 细节。
//      标记在显示前剥掉，所以数据层想精确控制就加前缀，不用改结构。
//   2. 没有显式标注时按分数挑：关键词 + 长度 + 位置；「测试 / lint / 版本号」这类过程性条目降权。
//   3. 一条都没过线时兜底取前几条，保证每版都有要点。
// 不依赖 React，纯函数，方便单测与以后复用（比如导出更新日志）。

/** 发布渠道：正式版 / 内测版。数据层没写时按正式版处理。 */
export type ChangelogChannel = 'release' | 'beta';

export interface ChangelogEntryLike {
  version: string;
  date: string;
  title: string;
  items: string[];
  channel?: ChangelogChannel;
}

/** 版本等级：大版本（正式）/ 内测大版本 / 小版本 / 补丁 */
export type VersionTier = 'major' | 'beta-major' | 'minor' | 'patch' | 'unknown';

export interface VersionLabel {
  raw: string;
  /** [正式大版本, 内测大版本, 小版本, 补丁]；只有本来就写成四段号才有 */
  parts: [number, number, number, number] | null;
  /** 数据里是否本来就是四段号（0.9.4 这类旧三段号不会硬凑成四段） */
  fourPart: boolean;
  tier: VersionTier;
  channel: ChangelogChannel;
}

/** 四段号里每一段的含义，给界面做图例用（1.2.3.4 依次对应） */
export const VERSION_PART_HINTS = ['正式大版本', '内测大版本', '小版本', '补丁'] as const;

/**
 * 解析版本号成四段，并推断等级与渠道。
 *   四段 1.2.3.4 → [1,2,3,4]，按段判级：
 *     第 4 段 >0 → 补丁；第 3 段 >0 → 小版本；第 2 段 >0 → 内测大版本；否则正式大版本
 *   三段 0.9.4 这类历史版本：不硬凑四段，保持原样显示，patch>0 时算小版本/补丁。
 * 允许前缀 v 与 -beta / -1 这类后缀。
 */
export function parseVersionLabel(version: string): VersionLabel {
  const raw = String(version || '').trim();
  const cleaned = raw.replace(/^v/i, '');
  const matched = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!matched) {
    return { raw, parts: null, fourPart: false, tier: 'unknown', channel: 'release' };
  }

  const fourPart = matched[4] !== undefined;
  const betaByName = /(?:^|[-._])(?:beta|rc|alpha|内测)/i.test(raw);
  const releaseByName = /(?:^|[-._])(?:release|正式)/i.test(raw);

  // 四段号是 1.0.0.1 才启用的新口径。0.9.4.1 这类「三段 + 热修号」的老版本
  // 长得像四段，但它们没有内测段这回事，照原样显示、按补丁处理。
  const legacyHotfix = fourPart && Number(matched[1]) === 0;

  if (!fourPart || legacyHotfix) {
    const major = Number(matched[1]);
    const minor = Number(matched[2]);
    const patch = Number(matched[3]);
    const hotfix = matched[4] !== undefined;
    // 主版本号是 0 的整条线都是内测（0.3.0 … 0.9.4.1），所以 0.x.0 这种
    // 「一个大版本」的发布，级别是内测大版本，不是正式大版本 —— 渠道和级别必须一致，
    // 否则内测栏里会出现「正式大版本」的徽标，读起来自相矛盾。
    // 老版本的四段写法（0.9.4.1）就是「小版本上的热修」，和第 4 段叫补丁是同一件事。
    const tier: VersionTier =
      major === 0 && minor === 0
        ? 'patch'
        : hotfix
          ? 'patch'
          : patch > 0
            ? 'minor'
            : major === 0
              ? 'beta-major'
              : 'major';
    return {
      raw,
      parts: null,
      fourPart: false,
      tier,
      // 主版本号是 0 的整条线都算内测（0.3.0 … 0.9.4.1），1.0.0 起才是正式版。
      channel: betaByName && !releaseByName ? 'beta' : major === 0 ? 'beta' : 'release',
    };
  }

  const parts: [number, number, number, number] = [
    Number(matched[1]),
    Number(matched[2]),
    Number(matched[3]),
    Number(matched[4]),
  ];
  const tier: VersionTier =
    parts[3] > 0 ? 'patch' : parts[2] > 0 ? 'minor' : parts[1] > 0 ? 'beta-major' : 'major';
  // 渠道只看第 2 段：它为 0 走正式线，大于 0 就说明这条发育在内测线上，
  // 哪怕是内测线上的小版本或补丁，也归到「内测版」里，不该混进正式版列表。
  // 名字里写死 release 的可以推翻这个推断（万一有正式线直接顶四段的特例）。
  const channel: ChangelogChannel = releaseByName
    ? 'release'
    : betaByName || parts[1] > 0
      ? 'beta'
      : 'release';
  return { raw, parts, fourPart, tier, channel };
}

/** 等级的中文名，给界面做徽标 */
export function versionTierText(tier: VersionTier): string {
  switch (tier) {
    case 'major':
      return '正式大版本';
    case 'beta-major':
      return '内测大版本';
    case 'minor':
      return '小版本';
    case 'patch':
      return '补丁';
    default:
      return '版本';
  }
}

export interface ChangelogGroup {
  /** 大要点：视觉上更重，最多 3–4 条（显式标注最多 6 条） */
  highlights: string[];
  /** 小细节：默认折叠 */
  details: string[];
}

export interface TextSegment {
  text: string;
  match: boolean;
}

/** 一版多少条以上算「大版本」 */
export const MAJOR_ITEM_THRESHOLD = 16;

/** 一版最多显示几条要点：条目多的版本多给一条 */
const HIGHLIGHT_CAP = 3;
const HIGHLIGHT_CAP_BIG = 4;
/** 显式标注也要防误用：超过这个数就顺延到细节里 */
const EXPLICIT_HIGHLIGHT_CAP = 6;
/** 打分过线才当要点；不过线说明这版确实没有明显的「大事」 */
const HIGHLIGHT_SCORE_LINE = 5;

const HIGHLIGHT_PREFIX = /^\s*(?:【要点】|\[要点\]|【重点】)\s*/;
const DETAIL_PREFIX = /^\s*(?:【细节】|\[细节\]|【其他】)\s*/;
const BOLD_RE = /\*\*[^*]+\*\*/;

/** 这条是否被标记成要点（前缀或 Markdown 粗体） */
export function isExplicitHighlight(item: string): boolean {
  return HIGHLIGHT_PREFIX.test(item) || BOLD_RE.test(item);
}

/** 这条是否被标记成细节（优先级高于要点前缀之外的一切推断） */
export function isExplicitDetail(item: string): boolean {
  return DETAIL_PREFIX.test(item);
}

/** 去掉渲染标记：【要点】/【细节】/ Markdown 粗体星号 */
export function stripItemMarker(item: string): string {
  return item
    .replace(HIGHLIGHT_PREFIX, '')
    .replace(DETAIL_PREFIX, '')
    .replace(/\*\*/g, '')
    .trim();
}

// 「这件事改写了什么」的强信号：重写 / 重做 / 找到根子 / 真 bug
const STRONG_RE = /(重写|重做|重构|重排|真因|真 bug|真凶|根子|根上|彻底|第一次|换了一[套层])/;
// 一般信号：新增、不再、修掉、换成……
const KEYWORD_RE = /(新增|新加|上线|不再|换(?:成|到|掉)|支持|修掉|修复|修好|加到|多了|改成)/;
// 过程性条目：测试条数、lint、版本号、文档，不是读者关心的「改了什么」
const NOISE_RE = /(测试|用例|npm test|条全过|lint|版本号|构建标记|CONTRIBUTORS|README|文档)/;

/**
 * 给一条改动打分。分值含义（可解释、可调）：
 *   强信号 +4，一般信号 +2，过程性 -5；
 *   长度 ≥80 / ≥50 / ≥30 分别 +3 / +2 / +1；
 *   位置前 1 / 2 / 3–4 分别 +3 / +2 / +1。
 */
export function scoreChangelogItem(item: string, index: number): number {
  const text = stripItemMarker(item);
  let score = 0;
  if (STRONG_RE.test(text)) score += 4;
  if (KEYWORD_RE.test(text)) score += 2;
  if (NOISE_RE.test(text)) score -= 5;
  if (text.length >= 80) score += 3;
  else if (text.length >= 50) score += 2;
  else if (text.length >= 30) score += 1;
  if (index === 0) score += 3;
  else if (index === 1) score += 2;
  else if (index <= 3) score += 1;
  return score;
}

/**
 * 把一版的所有条目分成「要点 / 细节」。
 * 显式标注优先；没有标注时按 scoreChangelogItem 取过线的若干条（保持原顺序）。
 */
export function groupChangelogItems(entry: Pick<ChangelogEntryLike, 'items'>): ChangelogGroup {
  const items = entry.items;

  // 只保留有内容的条目，并记住它在原文里的位置（位置影响打分）。
  const entries = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => stripItemMarker(item).length > 0);

  const forcedDetails = new Set<number>();
  entries.forEach(({ item, index }) => {
    if (isExplicitDetail(item)) forcedDetails.add(index);
  });

  const explicit = entries.filter(
    ({ item, index }) => !forcedDetails.has(index) && isExplicitHighlight(item),
  );

  if (explicit.length > 0) {
    const kept = explicit.slice(0, EXPLICIT_HIGHLIGHT_CAP);
    const keptIndex = new Set(kept.map(({ index }) => index));
    return {
      highlights: kept.map(({ item }) => stripItemMarker(item)),
      details: entries
        .filter(({ index }) => !keptIndex.has(index))
        .map(({ item }) => stripItemMarker(item)),
    };
  }

  const cap = entries.length >= MAJOR_ITEM_THRESHOLD ? HIGHLIGHT_CAP_BIG : HIGHLIGHT_CAP;
  const ranked = entries
    .filter(({ index }) => !forcedDetails.has(index))
    .map(({ item, index }) => ({ item, index, score: scoreChangelogItem(item, index) }))
    .sort((a, b) => b.score - a.score || a.index - b.index);

  let picked = ranked.filter(({ score }) => score >= HIGHLIGHT_SCORE_LINE).slice(0, cap);
  if (picked.length === 0) picked = ranked.slice(0, Math.min(cap, ranked.length));

  // 只有一条过线、而这版明明还有别的改动时，补一条次高分：
  // 单条「要点」撑不起一版，读者会以为其余全是鸡毛蒜皮。
  if (picked.length < 2 && entries.length >= 6) {
    for (const next of ranked) {
      if (picked.length >= 2) break;
      if (!picked.some(({ index }) => index === next.index)) picked = [...picked, next];
    }
  }

  const pickedIndex = new Set(picked.map(({ index }) => index));
  return {
    highlights: entries
      .filter(({ index }) => pickedIndex.has(index))
      .map(({ item }) => stripItemMarker(item)),
    details: entries
      .filter(({ index }) => !pickedIndex.has(index))
      .map(({ item }) => stripItemMarker(item)),
  };
}

/** 一个版本属于哪个渠道：显式 channel 优先，其次按版本号第 2 段推断 */
export function entryChannel(entry: Pick<ChangelogEntryLike, 'version' | 'channel'>): ChangelogChannel {
  if (entry.channel === 'beta' || entry.channel === 'release') return entry.channel;
  return parseVersionLabel(entry.version).channel;
}

/**
 * 大版本：正式大版本或内测大版本（1.0.0.0 / 1.2.0.0），或条目特别多。
 * 补丁（1.0.0.1）与小版本（1.0.1.0）都不是。
 */
export function isMajorVersion(entry: Pick<ChangelogEntryLike, 'version' | 'items'>): boolean {
  const tier = parseVersionLabel(entry.version).tier;
  if (tier === 'major' || tier === 'beta-major') return true;
  return entry.items.length >= MAJOR_ITEM_THRESHOLD;
}

/** 把整份日志按渠道拆开，两边都保持原来的先后顺序 */
export function splitByChannel<T>(
  entries: readonly T[],
  channelOf: (entry: T) => ChangelogChannel = (entry) =>
    entryChannel(entry as ChangelogEntryLike),
): { release: T[]; beta: T[] } {
  const release: T[] = [];
  const beta: T[] = [];
  for (const entry of entries) {
    if (channelOf(entry) === 'beta') beta.push(entry);
    else release.push(entry);
  }
  return { release, beta };
}

/** 搜索词：按空白拆成多个关键词，全部命中才算命中 */
export function queryTerms(query: string): string[] {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return [...new Set(terms)];
}

/** 文本是否命中搜索词（多个关键词取交集；空查询恒真） */
export function matchesQuery(text: string, query: string): boolean {
  const terms = queryTerms(query);
  if (terms.length === 0) return true;
  const haystack = text.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把文本按搜索词切成片段，命中的片段标 match: true，供页面高亮。
 * 长词优先，避免「导出」先吃掉「导出对话框」。
 */
export function splitByQuery(text: string, query: string): TextSegment[] {
  const terms = [...new Set(queryTerms(query))].sort((a, b) => b.length - a.length);
  if (terms.length === 0 || !text) return text ? [{ text, match: false }] : [];

  const lower = new Set(terms);
  const re = new RegExp('(' + terms.map(escapeRegExp).join('|') + ')', 'gi');
  return text
    .split(re)
    .filter((part) => part.length > 0)
    .map((part) => ({ text: part, match: lower.has(part.toLowerCase()) }));
}
