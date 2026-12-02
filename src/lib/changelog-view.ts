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

export interface ChangelogEntryLike {
  version: string;
  date: string;
  title: string;
  items: string[];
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

/** 大版本：x.y.0，或条目特别多 */
export function isMajorVersion(entry: Pick<ChangelogEntryLike, 'version' | 'items'>): boolean {
  return /^\d+\.\d+\.0$/.test(entry.version.trim()) || entry.items.length >= MAJOR_ITEM_THRESHOLD;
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
