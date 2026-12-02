// src/lib/workbench/batch-select.ts
// 0.8.9：「重新生成所选」的纯逻辑——挑选哪些照片、哪些算已有内容、
// 二次确认的文案、以及要传给模型的 existingTitles。
// 放在这里是为了能单测：页面里的循环、并发、落库都不适合在测试里跑。

import type { Photo } from '@/types/domain';

/** 与 BatchToolbar 的 PhotoFilter 同构；这里单独声明，纯逻辑不依赖组件 */
export type PhotoFilterKey = 'all' | 'success' | 'pending' | 'failed' | 'selected';

export function matchesPhotoFilter(photo: Photo, filter: PhotoFilterKey): boolean {
  switch (filter) {
    case 'success':
      return photo.status === 'success';
    case 'pending':
      return photo.status === 'idle';
    case 'failed':
      return photo.status === 'failed';
    case 'selected':
      return photo.selected;
    case 'all':
    default:
      return true;
  }
}

/**
 * 「全选」只选当前看得见的照片：筛选 + 关键字都生效时，
 * 用户看到的是「成功」里的三张，全选就不该把看不见的二十张也勾上。
 */
export function visiblePhotos(
  photos: Photo[],
  filter: PhotoFilterKey,
  keyword: string,
): Photo[] {
  const kw = keyword.trim().toLowerCase();
  return photos.filter((photo) => {
    if (!matchesPhotoFilter(photo, filter)) return false;
    if (!kw) return true;
    const a = photo.analysis;
    const hay = [a?.title ?? '', a?.story ?? '', photo.fileName, ...(a?.tags ?? [])]
      .join(' ')
      .toLowerCase();
    return hay.includes(kw);
  });
}

export function visiblePhotoIds(
  photos: Photo[],
  filter: PhotoFilterKey,
  keyword: string,
): string[] {
  return visiblePhotos(photos, filter, keyword).map((photo) => photo.id);
}

/**
 * 这张照片有没有「会被覆盖掉的内容」。
 * 不能只看 status === 'success'：失败的照片也可能留着上一次的标题与正文
 * （重新识别失败时只改 status，不动 analysis），那同样是要提醒用户的已有内容。
 */
export function hasGeneratedContent(photo: Photo): boolean {
  if (photo.status === 'success') return true;
  const a = photo.analysis;
  if (!a) return false;
  return Boolean((a.title ?? '').trim() || (a.story ?? '').trim());
}

export interface SelectionSummary {
  selected: number;
  generated: number;
}

export function summarizeSelection(photos: Photo[]): SelectionSummary {
  const picked = photos.filter((photo) => photo.selected);
  return {
    selected: picked.length,
    generated: picked.filter(hasGeneratedContent).length,
  };
}

/** 「已选 5 张 · 其中 3 张已生成」；没勾选时返回空串，调用方据此不渲染 */
export function formatSelectionSummary(summary: SelectionSummary): string {
  if (summary.selected <= 0) return '';
  if (summary.generated <= 0) return `已选 ${summary.selected} 张`;
  return `已选 ${summary.selected} 张 · 其中 ${summary.generated} 张已生成`;
}

export interface RegeneratePlan {
  /** 真正会重跑的照片 id，保持列表顺序 */
  ids: string[];
  targets: Photo[];
  /** 目标里已有内容、重生成会覆盖的张数 */
  generatedCount: number;
  /** 未入选照片的现有标题，传给 loadAnalyzeStyle / runBatchAnalysis 避重名 */
  existingTitles: string[];
}

/**
 * 挑出要重生成的照片。ids 里的每一张都会被重跑，不看状态
 * （idle / failed / success 都算）——用户勾它就是想让这张重做。
 */
export function planRegenerate(photos: Photo[], ids: string[]): RegeneratePlan {
  const wanted = new Set(ids);
  const targets = photos.filter((photo) => wanted.has(photo.id));
  const targetIds = new Set(targets.map((photo) => photo.id));

  const seen = new Set<string>();
  const existingTitles: string[] = [];
  for (const photo of photos) {
    // 正在重生成的照片，标题会被替换掉，不能算「已占用」
    if (targetIds.has(photo.id)) continue;
    const title = (photo.analysis?.title ?? '').trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    existingTitles.push(title);
  }

  return {
    ids: targets.map((photo) => photo.id),
    targets,
    generatedCount: targets.filter(hasGeneratedContent).length,
    existingTitles,
  };
}

/** 勾选的照片全部重生成（不看状态） */
export function planSelectedRegenerate(photos: Photo[]): RegeneratePlan {
  return planRegenerate(
    photos,
    photos.filter((photo) => photo.selected).map((photo) => photo.id),
  );
}

/** 「一键重生成」的旧口径：成功 + 失败的照片 */
export function planRegenerateAll(photos: Photo[]): RegeneratePlan {
  return planRegenerate(
    photos,
    photos
      .filter((photo) => photo.status === 'success' || photo.status === 'failed')
      .map((photo) => photo.id),
  );
}

export interface RegenerateConfirmCopy {
  /** 是否真的需要弹确认：只有勾选里含已有内容的照片才弹 */
  needed: boolean;
  title: string;
  description: string;
  confirmLabel: string;
}

/**
 * 二次确认文案。没勾选 / 都是空白照片时 needed=false，直接跑，不打扰。
 * 文案里带张数：用户得知道会覆盖掉几张已经写好的东西。
 */
export function describeRegenerateConfirm(plan: RegeneratePlan): RegenerateConfirmCopy {
  const total = plan.targets.length;
  if (total === 0) {
    return { needed: false, title: '', description: '', confirmLabel: '重新生成' };
  }

  const blank = total - plan.generatedCount;
  const title = `重新生成所选的 ${total} 张照片？`;
  const confirmLabel = '重新生成';
  if (plan.generatedCount === 0) {
    return {
      needed: false,
      title,
      description: '这些照片还没有成功生成过，重跑不会覆盖任何内容。',
      confirmLabel,
    };
  }

  const covered =
    blank > 0
      ? `其中 ${plan.generatedCount} 张已有标题与正文，重新生成会覆盖原有内容；其余 ${blank} 张会重新补全。`
      : `这 ${total} 张都已有标题与正文，重新生成会覆盖原有内容。`;

  return {
    needed: true,
    title,
    description: `${covered}模型会逐张重跑，过程中可以随时停止。`,
    confirmLabel,
  };
}

/**
 * 0.9.0：重试失败项——状态栏那颗「失败 N」旁边的一键修复。
 * 只挑 status === 'failed'，成功与待处理一概不碰（用户点它是为了把红的变绿，不是重做全部）。
 * 失败的照片往往还留着上一次的标题/正文，所以 generatedCount 会 >0，
 * 这里沿用 planRegenerate 的口径，确认框照旧会说清楚会覆盖几张。
 */
export function planRetryFailed(photos: Photo[]): RegeneratePlan {
  const ids = photos.filter((photo) => photo.status === 'failed').map((photo) => photo.id);
  return planRegenerate(photos, ids);
}

/** 0.9.0：失败项在界面上的一句话，statusbar 与 toast 共用 */
export function describeRetryFailed(count: number): string {
  if (count <= 0) return '没有失败的照片';
  return count === 1 ? '重试这 1 张失败的照片' : `重试这 ${count} 张失败的照片`;
}
