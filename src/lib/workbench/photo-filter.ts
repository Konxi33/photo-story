// src/lib/workbench/photo-filter.ts
// 0.9.0：工作台的「筛选 + 排序」纯逻辑。
//
// 为什么单独拆出来：页面里既要把结果喂给网格，又要算「筛出 N / 共 M」、要「一键选中筛出的」、
// 还要把用户上次的筛选存进 localStorage 免得刷新丢失 —— 这些都需要一组可单测的纯函数。
// 另外排序只发生在**视图层**：不写回 photos 数组、不碰 PhotoRepository.reorder，
// 否则用户按「评分」看一眼，成书顺序就跟着变了。

import type { Photo } from '@/types/domain';
import { hasGeneratedContent, matchesPhotoFilter, type PhotoFilterKey } from '@/lib/workbench/batch-select';

/** 状态维度：五档之外，筛选面板里把「待处理」拆成「未生成 / 处理中」两种更准确 */
export type StatusCriterion = 'none' | 'generated' | 'failed' | 'processing';

/** 评分维度 */
export type ScoreCriterion = 'none' | 'high' | 'mid' | 'low';

export const STATUS_CRITERIA: ReadonlyArray<{ value: StatusCriterion; label: string; hint: string }> = [
  { value: 'none', label: '未生成', hint: '还没跑过 AI，没有标题与正文' },
  { value: 'generated', label: '已生成', hint: '已经有标题或正文（含失败但保留了旧内容的）' },
  { value: 'failed', label: '失败', hint: '上一次生成/评分报错' },
  { value: 'processing', label: '处理中', hint: '正在跑模型' },
];

export const SCORE_CRITERIA: ReadonlyArray<{ value: ScoreCriterion; label: string }> = [
  { value: 'none', label: '未评分' },
  { value: 'high', label: '≥ 80 分' },
  { value: 'mid', label: '60–80 分' },
  { value: 'low', label: '< 60 分' },
];

export interface WorkbenchFilter {
  /** 关键词：标题 / 正文 / 标签 / 文件名 */
  keyword: string;
  /** 旧的状态页签（全部/成功/待处理/失败/已选），保留兼容 */
  preset: PhotoFilterKey;
  /** 状态：多选，空数组 = 不限 */
  status: StatusCriterion[];
  /** 评分：null = 不限 */
  score: ScoreCriterion | null;
  /** 章节 id；null = 不限，'__none__' = 未归章 */
  chapterId: string | null;
  /** 标签：多选 chips，取**交集**（一张照片要同时带这些标签） */
  tags: string[];
  /** 只看有配文的（正文非空） */
  withStory: boolean;
}

export const UNASSIGNED_CHAPTER = '__none__';

export const EMPTY_FILTER: WorkbenchFilter = {
  keyword: '',
  preset: 'all',
  status: [],
  score: null,
  chapterId: null,
  tags: [],
  withStory: false,
};

/** 评分取 analysis.score.overall；没有则 undefined */
export function photoScore(photo: Photo): number | undefined {
  const overall = photo.analysis?.score?.overall;
  return typeof overall === 'number' && Number.isFinite(overall) ? overall : undefined;
}

/** 「未生成」的准确口径：不是成功、也没有任何已有内容 */
export function isUngenerated(photo: Photo): boolean {
  if (photo.status === 'success') return false;
  if (photo.status === 'processing') return false;
  return !hasGeneratedContent(photo);
}

function matchesStatus(photo: Photo, status: StatusCriterion): boolean {
  switch (status) {
    case 'none':
      return isUngenerated(photo);
    case 'generated':
      return hasGeneratedContent(photo);
    case 'failed':
      return photo.status === 'failed';
    case 'processing':
      return photo.status === 'processing';
    default:
      return true;
  }
}

export function matchesScore(score: number | undefined, criterion: ScoreCriterion | null): boolean {
  if (!criterion) return true;
  if (criterion === 'none') return score === undefined;
  if (score === undefined) return false;
  if (criterion === 'high') return score >= 80;
  if (criterion === 'mid') return score >= 60 && score < 80;
  return score < 60;
}

/** 关键词命中：标题、正文、标签、文件名、心境 */
export function matchesKeyword(photo: Photo, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return true;
  const a = photo.analysis;
  const hay = [
    a?.title ?? '',
    a?.story ?? '',
    photo.fileName,
    a?.mood ?? '',
    ...(a?.tags ?? []),
  ]
    .join(' ')
    .toLowerCase();
  return hay.includes(kw);
}

export interface PhotoContext {
  /** 照片 id → 所属章节 id（不在任何章节里就是 undefined） */
  chapterOf?: ReadonlyMap<string, string>;
}

export function matchesFilter(photo: Photo, filter: WorkbenchFilter, ctx: PhotoContext = {}): boolean {
  if (!matchesPhotoFilter(photo, filter.preset)) return false;
  if (!matchesKeyword(photo, filter.keyword)) return false;
  if (filter.status.length > 0 && !filter.status.some((s) => matchesStatus(photo, s))) return false;
  if (!matchesScore(photoScore(photo), filter.score)) return false;
  if (filter.chapterId) {
    const chapter = ctx.chapterOf?.get(photo.id);
    if (filter.chapterId === UNASSIGNED_CHAPTER) {
      if (chapter) return false;
    } else if (chapter !== filter.chapterId) {
      return false;
    }
  }
  if (filter.tags.length > 0) {
    const own = new Set((photo.analysis?.tags ?? []).map((t) => t.trim()));
    if (!filter.tags.every((t) => own.has(t))) return false;
  }
  if (filter.withStory) {
    if (!(photo.analysis?.story ?? '').trim()) return false;
  }
  return true;
}

/**
 * 筛选。没给 keyword 时沿用 filter.keyword；grid 的显式 keyword 优先级更高（0.8.9 的旧参数）。
 */
export function filterPhotos(
  photos: Photo[],
  filter: WorkbenchFilter,
  ctx: PhotoContext = {},
  keywordOverride?: string,
): Photo[] {
  const effective: WorkbenchFilter =
    keywordOverride === undefined ? filter : { ...filter, keyword: keywordOverride };
  if (isEmptyFilter(effective)) return photos;
  return photos.filter((photo) => matchesFilter(photo, effective, ctx));
}

/** 没有任何筛选条件 = 全量（调用方可以据此跳过整轮 filter） */
export function isEmptyFilter(filter: WorkbenchFilter): boolean {
  return (
    filter.preset === 'all' &&
    !filter.keyword.trim() &&
    filter.status.length === 0 &&
    filter.score === null &&
    filter.chapterId === null &&
    filter.tags.length === 0 &&
    !filter.withStory
  );
}

/** 生效中的筛选条数（徽标数字用） */
export function countActiveFilters(filter: WorkbenchFilter): number {
  let n = 0;
  if (filter.keyword.trim()) n += 1;
  if (filter.status.length > 0) n += 1;
  if (filter.score) n += 1;
  if (filter.chapterId) n += 1;
  if (filter.tags.length > 0) n += 1;
  if (filter.withStory) n += 1;
  return n;
}

export function formatFilterCount(shown: number, total: number): string {
  return shown === total ? `共 ${total} 张` : `筛出 ${shown} / 共 ${total} 张`;
}

/**
 * 项目里有出现过的全部标签（按出现次数降序），筛选面板的 chips 用。
 * 只统计已生成照片的标签。
 */
export function collectTags(photos: Photo[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const photo of photos) {
    const seen = new Set<string>();
    for (const raw of photo.analysis?.tags ?? []) {
      const tag = raw.trim();
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
}

// ---------------------------------------------------------------------------
// 排序
// ---------------------------------------------------------------------------

export type SortKey = 'manual' | 'takenAt' | 'score' | 'title';

export interface SortOption {
  id: string;
  key: SortKey;
  dir: 'asc' | 'desc';
  label: string;
  short: string;
}

export const SORT_OPTIONS: ReadonlyArray<SortOption> = [
  { id: 'manual', key: 'manual', dir: 'asc', label: '手动顺序（拖拽排列）', short: '手动' },
  { id: 'takenAt-desc', key: 'takenAt', dir: 'desc', label: '拍摄时间：新的在前', short: '时间 ↓' },
  { id: 'takenAt-asc', key: 'takenAt', dir: 'asc', label: '拍摄时间：旧的在前', short: '时间 ↑' },
  { id: 'score-desc', key: 'score', dir: 'desc', label: '评分：高的在前', short: '评分 ↓' },
  { id: 'score-asc', key: 'score', dir: 'asc', label: '评分：低的在前', short: '评分 ↑' },
  { id: 'title-asc', key: 'title', dir: 'asc', label: '标题：按编码顺序', short: '标题 ↑' },
  { id: 'title-desc', key: 'title', dir: 'desc', label: '标题：按倒序', short: '标题 ↓' },
];

export const DEFAULT_SORT_ID = 'manual';

export function findSortOption(id: string): SortOption {
  return SORT_OPTIONS.find((option) => option.id === id) ?? SORT_OPTIONS[0]!;
}

/** 拍摄时间：EXIF 优先，其次文件/导入时间 */
export function captureTime(photo: Photo): number {
  return photo.takenAt ?? photo.exif?.takenAt ?? photo.createdAt;
}

function compareTitle(a: Photo, b: Photo): number {
  const ta = (a.analysis?.title ?? '').trim();
  const tb = (b.analysis?.title ?? '').trim();
  // 没标题的沉底（不论升降序）：空标题不是「最小的标题」
  if (!ta && !tb) return 0;
  if (!ta) return 1;
  if (!tb) return -1;
  return ta.localeCompare(tb, 'zh-Hans-CN');
}

/**
 * 排序。永远是**稳定**的：同值时回落到手动顺序（photo.order），再回落到 id，
 * 这样「按评分排完再按时间排」不会让同分照片乱跳。
 * 未评分一律排在最后（评分维度上它是「没有值」，不是 0 分）。
 */
export function sortPhotos(photos: Photo[], sortId: string): Photo[] {
  const option = findSortOption(sortId);
  if (option.key === 'manual') return photos;

  const dir = option.dir === 'asc' ? 1 : -1;
  const indexed = photos.map((photo, index) => ({ photo, index }));
  indexed.sort((a, b) => {
    let primary = 0;
    if (option.key === 'takenAt') {
      primary = (captureTime(a.photo) - captureTime(b.photo)) * dir;
    } else if (option.key === 'score') {
      const sa = photoScore(a.photo);
      const sb = photoScore(b.photo);
      if (sa === undefined && sb === undefined) primary = 0;
      else if (sa === undefined) return 1;
      else if (sb === undefined) return -1;
      else primary = (sa - sb) * dir;
    } else {
      primary = compareTitle(a.photo, b.photo);
      const emptyA = !(a.photo.analysis?.title ?? '').trim();
      const emptyB = !(b.photo.analysis?.title ?? '').trim();
      // 没标题的沉底，不受方向影响
      if (emptyA !== emptyB) return emptyA ? 1 : -1;
      if (!emptyA) primary *= dir;
    }
    if (primary !== 0) return primary;
    // 稳定回落：先按 photos 数组里的原始位置 —— 用户眼里的「手动顺序」就是数组顺序
    if (a.photo.order !== b.photo.order) return a.photo.order - b.photo.order;
    if (a.index !== b.index) return a.index - b.index;
    return a.photo.id < b.photo.id ? -1 : a.photo.id > b.photo.id ? 1 : 0;
  });
  return indexed.map((item) => item.photo);
}

/** 先筛后排（排序不改动原数组） */
export function filterAndSort(
  photos: Photo[],
  filter: WorkbenchFilter,
  sortId: string,
  ctx: PhotoContext = {},
): Photo[] {
  return sortPhotos(filterPhotos(photos, filter, ctx), sortId);
}

// ---------------------------------------------------------------------------
// 持久化（localStorage，按项目分开存）
// ---------------------------------------------------------------------------

const STORAGE_PREFIX = 'ps:workbench:view:';

function storageKey(projectId: string): string {
  return STORAGE_PREFIX + projectId;
}

export interface StoredView {
  filter: WorkbenchFilter;
  sortId: string;
  columns?: number;
}

export function sanitizeFilter(raw: unknown): WorkbenchFilter {
  const input = (raw ?? {}) as Partial<WorkbenchFilter>;
  const statusSet = new Set<StatusCriterion>(['none', 'generated', 'failed', 'processing']);
  const presetSet = new Set<PhotoFilterKey>(['all', 'success', 'pending', 'failed', 'selected']);
  const tags = Array.isArray(input.tags) ? input.tags.filter((t): t is string => typeof t === 'string') : [];
  const status = Array.isArray(input.status)
    ? input.status.filter((s): s is StatusCriterion => statusSet.has(s as StatusCriterion))
    : [];
  return {
    keyword: typeof input.keyword === 'string' ? input.keyword : '',
    preset: presetSet.has(input.preset as PhotoFilterKey) ? (input.preset as PhotoFilterKey) : 'all',
    status,
    score:
      input.score === 'none' || input.score === 'high' || input.score === 'mid' || input.score === 'low'
        ? input.score
        : null,
    chapterId: typeof input.chapterId === 'string' && input.chapterId ? input.chapterId : null,
    tags,
    withStory: input.withStory === true,
  };
}

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    // 隐私模式 / 沙箱里访问 localStorage 会直接抛
    return null;
  }
}

export function loadView(projectId: string): StoredView | null {
  const store = storage();
  if (!store) return null;
  try {
    const text = store.getItem(storageKey(projectId));
    if (!text) return null;
    const parsed = JSON.parse(text) as Partial<StoredView>;
    return {
      filter: sanitizeFilter(parsed.filter),
      sortId: typeof parsed.sortId === 'string' && SORT_OPTIONS.some((o) => o.id === parsed.sortId)
        ? parsed.sortId
        : DEFAULT_SORT_ID,
      columns: typeof parsed.columns === 'number' ? parsed.columns : undefined,
    };
  } catch {
    return null;
  }
}

export function saveView(projectId: string, view: StoredView): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(storageKey(projectId), JSON.stringify(view));
  } catch {
    // 隐私模式 / 配额满：筛选状态丢了不影响干活，静默
  }
}
