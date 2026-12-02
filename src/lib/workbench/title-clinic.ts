// src/lib/workbench/title-clinic.ts
// 0.9.0：「标题诊所」—— 批量整理整个项目的标题（纯本地，零成本）。
//
// 三件事：
//  1. 诊断：扫全项目已生成的标题，找出模板化（同一结构 ≥3 张）、超长、过短、重复/近重复；
//  2. 开方：用 src/lib/ai/title-doctor.ts 的 refineTitle / fitTitleToRange 给出一条「建议的标题」，
//     并用**当前已采用的标题**作为 existingTitles，避免两批照片都改成同一个名字；
//  3. 采纳：输出 { photoId, from, to } 的补丁，由页面自己写库（这里不碰 db）。
//
// 为什么不用 AI：用户一次整理几十上百条标题，调模型既慢又花钱，而且标题诊所解决问题的方式
// 是「换一个句式 / 截短 / 去重」，这些都有确定性的本地实现。

import {
  fitTitleToRange,
  looksLikeCommaTemplate,
  looksLikeDashTemplate,
  refineTitle,
} from '@/lib/ai/title-doctor';
import type { Photo, TitleRange, TitleStyle } from '@/types/domain';

export type TitleIssueKind = 'duplicate' | 'near-duplicate' | 'templated' | 'too-long' | 'too-short';

export const TITLE_ISSUE_LABELS: Record<TitleIssueKind, string> = {
  duplicate: '完全重复',
  'near-duplicate': '近重复',
  templated: '模板化',
  'too-long': '超长',
  'too-short': '过短',
};

/** 一种结构至少多少张才算「模板化」 —— 与 title-doctor 的 SHAPE_REPEAT_LIMIT 同口径 */
export const TEMPLATE_REPEAT_LIMIT = 3;

/** 默认区间：下限 2 字（一个字的标题算「过短」），上限 12 字 */
export const DEFAULT_TITLE_RANGE: TitleRange = { min: 2, max: 12 };

export interface TitleIssue {
  kind: TitleIssueKind;
  /** 给用户看的说明，例如「「A—B」结构用了 5 张」 */
  detail: string;
}

export interface TitleFix {
  photoId: string;
  fileName: string;
  from: string;
  /** 建议的标题；null 表示本地的标题医生也给不出更好的写法（交给用户手动改） */
  to: string | null;
  note: string | null;
  issues: TitleIssue[];
  /** 句法模板名（「地名—名词（破折号）」「A，B 两段式」…），重复项里显示 */
  template: string | null;
}

export interface TitleClinicResult {
  fixes: TitleFix[];
  /** 扫了多少张有条目的照片 */
  scanned: number;
  /** 有问题的条数 */
  problemCount: number;
  /** 各类问题的计数 */
  byKind: Record<TitleIssueKind, number>;
}

export function titleChars(title: string): number {
  return Array.from(title.replace(/\s+/g, '')).length;
}

/** 标题的「指纹」：去空白、去标点、小写 —— 用来判近重复 */
export function titleFingerprint(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s，,、。.·—–\-—：:!！?？「」『』"'"'《》<>()（）\[\]【】…~～]+/g, '');
}

function bigrams(text: string): string[] {
  const chars = Array.from(text);
  if (chars.length < 2) return chars;
  const out: string[] = [];
  for (let i = 0; i < chars.length - 1; i += 1) out.push(chars[i]! + chars[i + 1]!);
  return out;
}

/** Dice 系数（0–1），≥0.8 视为近重复 */
export function similarity(a: string, b: string): number {
  const fa = titleFingerprint(a);
  const fb = titleFingerprint(b);
  if (!fa || !fb) return 0;
  if (fa === fb) return 1;
  const ga = bigrams(fa);
  const gb = bigrams(fb);
  if (ga.length === 0 || gb.length === 0) return 0;
  const pool = new Map<string, number>();
  for (const g of ga) pool.set(g, (pool.get(g) ?? 0) + 1);
  let hits = 0;
  for (const g of gb) {
    const left = pool.get(g) ?? 0;
    if (left > 0) {
      hits += 1;
      pool.set(g, left - 1);
    }
  }
  return (2 * hits) / (ga.length + gb.length);
}

/**
 * 近重复判定：Dice ≥ 阈值，或者**一条完整包含另一条**且较短那条有 3 字以上。
 * 后者是用户最常遇到的场景：「桥底，凌晨」和「桥底，凌晨三点」——
 * 短的整段都出现在长的里面，排开看就是同一张照片写了两遍。
 */
export function isNearDuplicate(a: string, b: string): boolean {
  const fa = titleFingerprint(a);
  const fb = titleFingerprint(b);
  if (!fa || !fb) return false;
  if (fa === fb) return true;
  const short = fa.length <= fb.length ? fa : fb;
  const long = fa.length <= fb.length ? fb : fa;
  if (Array.from(short).length >= 3 && long.includes(short)) return true;
  return similarity(a, b) >= NEAR_DUPLICATE_THRESHOLD;
}

export const NEAR_DUPLICATE_THRESHOLD = 0.8;

type TemplateKind = 'dash' | 'comma';

function templateOf(title: string): TemplateKind | null {
  if (looksLikeDashTemplate(title)) return 'dash';
  if (looksLikeCommaTemplate(title)) return 'comma';
  return null;
}

const TEMPLATE_NAMES: Record<TemplateKind, string> = {
  dash: '「地名—名词」破折号',
  comma: '「A，B」逗号两段式',
};

export interface ClinicOptions {
  /** 标题字数区间，默认 2–12 */
  range?: TitleRange;
  /** 命名法；不传就交给标题医生自己选句式 */
  style?: TitleStyle;
  /** 判重复时是否忽略标点与空格（默认是） */
  strictDuplicate?: boolean;
}

/**
 * 诊断整个项目。
 * - 重复 / 近重复：取「后出现的」那条开药（保留第一条，用户看到的第一版往往是先写对的）；
 * - 模板化：同一种结构 ≥3 张时，**保留前两张**，从第三张开始建议改写；
 * - 超长 / 过短：逐条按字数区间收口。
 */
export function diagnoseTitles(photos: Photo[], options: ClinicOptions = {}): TitleClinicResult {
  const range = normalizeRange(options.range ?? DEFAULT_TITLE_RANGE);
  const withTitle = photos
    .map((photo) => ({ photo, title: (photo.analysis?.title ?? '').trim() }))
    .filter((item) => item.title.length > 0);

  const issues = new Map<string, TitleIssue[]>();
  const add = (id: string, issue: TitleIssue): void => {
    const list = issues.get(id) ?? [];
    list.push(issue);
    issues.set(id, list);
  };

  // ---- 重复 / 近重复 ----
  const seen = new Map<string, { title: string }>();
  const pool: Array<{ id: string; title: string }> = [];
  for (const { photo, title } of withTitle) {
    const key = titleFingerprint(title);
    const exact = seen.get(key);
    if (exact) {
      add(photo.id, { kind: 'duplicate', detail: `与另一张完全同名：「${title}」` });
      continue;
    }
    seen.set(key, { title });
    let near: { id: string; title: string } | null = null;
    for (const other of pool) {
      if (isNearDuplicate(title, other.title)) {
        near = other;
        break;
      }
    }
    if (near) {
      add(photo.id, { kind: 'near-duplicate', detail: `与「${near.title}」几乎一样` });
    }
    pool.push({ id: photo.id, title });
  }

  // ---- 模板化 ----
  const byTemplate = new Map<TemplateKind, Array<{ id: string; title: string }>>();
  for (const { photo, title } of withTitle) {
    const kind = templateOf(title);
    if (!kind) continue;
    const list = byTemplate.get(kind) ?? [];
    list.push({ id: photo.id, title });
    byTemplate.set(kind, list);
  }
  for (const [kind, list] of byTemplate) {
    if (list.length < TEMPLATE_REPEAT_LIMIT) continue;
    for (const item of list.slice(2)) {
      add(item.id, {
        kind: 'templated',
        detail: `${TEMPLATE_NAMES[kind]}结构共用 ${list.length} 张`,
      });
    }
  }

  // ---- 字数 ----
  for (const { photo, title } of withTitle) {
    const n = titleChars(title);
    if (n > range.max) add(photo.id, { kind: 'too-long', detail: `${n} 字，超过 ${range.max} 字上限` });
    else if (n < range.min) add(photo.id, { kind: 'too-short', detail: `只有 ${n} 字` });
  }

  // 按项目顺序开药；在逐条开方时把已采用的标题（含前面刚建议的）当作 existingTitles
  const order = new Map(photos.map((photo, index) => [photo.id, index]));
  const ranked = withTitle
    .filter(({ photo }) => issues.has(photo.id))
    .sort((a, b) => (order.get(a.photo.id) ?? 0) - (order.get(b.photo.id) ?? 0));

  const adopted: string[] = withTitle
    .filter(({ photo }) => !issues.has(photo.id))
    .map(({ title }) => title);

  const fixes: TitleFix[] = [];
  const byKind: Record<TitleIssueKind, number> = {
    duplicate: 0,
    'near-duplicate': 0,
    templated: 0,
    'too-long': 0,
    'too-short': 0,
  };

  for (const { photo, title } of ranked) {
    const list = issues.get(photo.id) ?? [];
    for (const issue of list) byKind[issue.kind] += 1;
    const fix = proposeTitle(photo, title, list, range, options.style, adopted);
    if (fix.to) {
      adopted.push(fix.to);
    } else {
      // 医生给不出建议时，原样保留，避免后面被当成「已占用」以外的名字反复撞车
      adopted.push(title);
    }
    fixes.push(fix);
  }

  return {
    fixes,
    scanned: withTitle.length,
    problemCount: fixes.length,
    byKind,
  };
}

function normalizeRange(range: TitleRange): TitleRange {
  const min = Math.max(1, Math.floor(Number.isFinite(range.min) ? range.min : DEFAULT_TITLE_RANGE.min));
  const max = Math.max(min, Math.floor(Number.isFinite(range.max) ? range.max : DEFAULT_TITLE_RANGE.max));
  return { min, max };
}

function proposeTitle(
  photo: Photo,
  title: string,
  list: TitleIssue[],
  range: TitleRange,
  style: TitleStyle | undefined,
  existing: string[],
): TitleFix {
  const story = photo.analysis?.story ?? '';
  const index = photo.order + 1;
  const ctx = { story, style, range, index, existingTitles: existing };

  // 顺序很关键：先 refineTitle（它管句法：句子感、破折号模板、标签串、套话…），
  // 再 fitTitleToRange（它管字数下限/上限收口）。
  // 只在该管的时候跑：refineTitle 本身不动「只是超长」以外的干净标题，
  // 而 fitTitleToRange 会把短标题用正文锚点补长 —— 那是「不足 N 字」的活儿，别把干净标题撑胖。
  const outOfRange = titleChars(title) > range.max || titleChars(title) < range.min;
  const refined = refineTitle(title, { ...ctx, existingTitles: [...existing, title] });
  let next = refined.title;
  let note = refined.note;
  const stillOutOfRange = titleChars(next) > range.max || titleChars(next) < range.min;
  if (next === title && !outOfRange) {
    // 句法与字数都没问题，只是撞名：走加编号兜底
  } else if (stillOutOfRange) {
    const fitted = fitTitleToRange(next, { ...ctx, existingTitles: [...existing, next] });
    next = fitted.title;
    note = fitted.note ?? note;
  }

  if (!next || next.trim() === title) {
    // 标题本身没问题、只是别的照片跟它撞了：改写一个「同义但不同字」的，实在改不出就留空
    const alt = suffixVariant(title, existing, range);
    return {
      photoId: photo.id,
      fileName: photo.fileName,
      from: title,
      to: alt,
      note: alt ? '与别的照片撞名，后面加了编号区分' : '改不出不撞名的写法，建议手动改',
      issues: list,
      template: list.some((i) => i.kind === 'templated') ? templateOf(title) : null,
    };
  }

  return {
    photoId: photo.id,
    fileName: photo.fileName,
    from: title,
    to: next.trim(),
    note,
    issues: list,
    template: list.some((i) => i.kind === 'templated') ? templateOf(title) : null,
  };
}

/** 撞名兜底：「桥底，凌晨」→「桥底，凌晨 2」，并且避开已用标题 */
export function suffixVariant(title: string, existing: string[], range: TitleRange): string | null {
  const used = new Set(existing.map((t) => t.trim()));
  const base = title.trim();
  if (!base) return null;
  for (let n = 2; n <= 99; n += 1) {
    const chars = Array.from(base);
    const suffix = ` ${String(n)}`;
    const keep = chars.slice(0, Math.max(1, range.max - Array.from(suffix).length)).join('').trim();
    const candidate = keep + suffix;
    if (!used.has(candidate) && titleChars(candidate) <= range.max) return candidate;
  }
  return null;
}

/** 采纳：返回要写库的补丁（只含有建议的条目） */
export function buildAdoption(ids: string[], result: TitleClinicResult): Array<{ photoId: string; title: string }> {
  const wanted = new Set(ids);
  return result.fixes
    .filter((fix) => fix.to && wanted.has(fix.photoId))
    .map((fix) => ({ photoId: fix.photoId, title: fix.to as string }));
}

export function describeClinicResult(result: TitleClinicResult): string {
  if (result.problemCount === 0) return '标题都很干净，没有需要整理的地方';
  const parts: string[] = [];
  for (const kind of Object.keys(result.byKind) as TitleIssueKind[]) {
    const n = result.byKind[kind];
    if (n > 0) parts.push(`${TITLE_ISSUE_LABELS[kind]} ${n}`);
  }
  return `扫了 ${result.scanned} 条标题，发现 ${result.problemCount} 条需要整理：${parts.join(' · ')}`;
}

/**
 * 0.9.0：卡片上的「小三角」用的轻量诊断。
 *
 * 网格里每张卡片都要一条提示，但 `diagnoseTitles` 要为每条开药（跑 refineTitle / fitTitleToRange），
 * 500 张照片就是几千次改写 —— 不能挂在每次照片状态变化上。这里只做 O(n) 的判重、
 * 查字数、数结构，给出「该去看一眼标题诊所」的信号，点开面板才做真正的改写。
 *
 * 返回 photoId → 一句中文原因；没有问题的照片不在 map 里。
 */
export function quickTitleWarnings(
  photos: Photo[],
  range: TitleRange = DEFAULT_TITLE_RANGE,
): Map<string, string> {
  const { min, max } = normalizeRange(range);
  const titles = photos
    .map((photo) => ({ id: photo.id, title: (photo.analysis?.title ?? '').trim() }))
    .filter((item) => item.title.length > 0);

  const byFingerprint = new Map<string, string[]>();
  const byTemplate = new Map<TemplateKind, string[]>();
  const warnings = new Map<string, string>();

  for (const { id, title } of titles) {
    const key = titleFingerprint(title);
    const same = byFingerprint.get(key) ?? [];
    same.push(id);
    byFingerprint.set(key, same);

    const kind = templateOf(title);
    if (kind) {
      const list = byTemplate.get(kind) ?? [];
      list.push(id);
      byTemplate.set(kind, list);
    }

    const count = titleChars(title);
    if (count > max) warnings.set(id, `标题超长：${count} 字，上限 ${max} 字`);
    else if (count < min) warnings.set(id, `标题过短：只有 ${count} 字`);
  }

  for (const [, ids] of byFingerprint) {
    if (ids.length < 2) continue;
    for (const id of ids) warnings.set(id, `标题重复：有 ${ids.length} 张同名`);
  }

  for (const [kind, ids] of byTemplate) {
    if (ids.length < TEMPLATE_REPEAT_LIMIT) continue;
    // 已经有更具体的「重复 / 超长」就不覆盖，模板化是更弱的信号
    for (const id of ids) {
      if (!warnings.has(id)) {
        warnings.set(id, `${TEMPLATE_NAMES[kind]}结构一共 ${ids.length} 张，读起来像模板`);
      }
    }
  }

  return warnings;
}

