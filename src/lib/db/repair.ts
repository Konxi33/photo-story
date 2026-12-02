// src/lib/db/repair.ts
// 「被打断的照片」状态修复，以及批量生成该挑哪些照片的纯函数。
//
// 背景（0.9.0）：批量生成中途崩溃 / 强退 / 刷新后，照片会一直停在 processing。
// 而工作台的批量生成只挑 idle | failed，于是这些照片永远显示「处理中」、
// 永远被跳过。首页（src/app/projects/page.tsx）加载时会调 repairInterruptedPhotos()
// 兜底，但用户直接进项目工作台（或一直不关这个页面）就没人修。
//
// 用法（工作台接线，本文件不改 src/app/**）：
//   import { repairStuckPhotos, pickRegenerableIds } from '@/lib/db/repair';
//   useEffect(() => {
//     void repairStuckPhotos(projectId).then((n) => {
//       if (n > 0) void refreshPhotos(); // 修好了几张就让列表重新读一次
//     });
//   }, [projectId]);
//   批量目标：const ids = pickRegenerableIds(photos);
//
// repairStuckPhotos 是幂等的：重复调用、并发调用都不会写坏数据，
// 只把「processing 且 10 分钟没动过」的照片标成 failed（可重试），
// 正在跑的照片（updatedAt 很新）不会被误伤。

'use client';

import { PHOTO_ERROR_LABELS } from '@/config/app';
import type { Photo } from '@/types/domain';

import { getDB } from './client';
import { PhotoRepository } from './repository';
import { IDX } from './schema';

/**
 * processing 超过这个时长就认为「已经死了」。
 * 识别单张照片的正常耗时在几秒到两分钟，10 分钟足够宽松，
 * 不会被正常的慢请求误判。
 */
export const STUCK_PROCESSING_MS = 10 * 60 * 1000;

/** 卡死的 processing（超过 STUCK_PROCESSING_MS 没有更新） */
export function isStuckProcessing(photo: Photo, now: number = Date.now()): boolean {
  if (photo.status !== 'processing') return false;
  return now - (photo.updatedAt || 0) >= STUCK_PROCESSING_MS;
}

/**
 * 这张照片能不能进批量生成。
 *   idle / failed                      → 可以（从未生成过，或上次失败可重试）
 *   processing 且超过 10 分钟没更新     → 可以（上次被中断，等同失败）
 *   processing 且刚更新过               → 不可以（正在跑，别插一脚）
 *   已在回收站（deletedAt）             → 不可以
 */
export function isRegenerable(photo: Photo, now: number = Date.now()): boolean {
  if (photo.deletedAt) return false;
  if (photo.status === 'idle' || photo.status === 'failed') return true;
  return isStuckProcessing(photo, now);
}

/** 批量生成的目标集合 */
export function pickRegenerable(photos: Photo[], now: number = Date.now()): Photo[] {
  return photos.filter((photo) => isRegenerable(photo, now));
}

/** 同上，只要 id，方便直接喂给 runBatchAnalysis */
export function pickRegenerableIds(photos: Photo[], now: number = Date.now()): string[] {
  return pickRegenerable(photos, now).map((photo) => photo.id);
}

function interruptedError(): Photo['error'] {
  return {
    code: 'INTERRUPTED',
    message: PHOTO_ERROR_LABELS.INTERRUPTED,
    retryable: true,
    attempts: 1,
    at: Date.now(),
  };
}

async function markInterrupted(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  await PhotoRepository.updateMany(ids, { status: 'failed', error: interruptedError() });
  return ids.length;
}

/**
 * 把上次被刷新/关闭打断、卡在 processing 的照片统一标为 failed。
 * 首页调用，失败只打日志，绝不阻塞页面。
 *
 * 不做时长判断：首页加载时不可能有批量任务在跑，所有 processing 都是残留。
 */
export async function repairInterruptedPhotos(): Promise<number> {
  try {
    const db = await getDB();
    const all = await db.getAll('photos');
    const ids = all.filter((p) => p.status === 'processing').map((p) => p.id);
    return await markInterrupted(ids);
  } catch (error) {
    console.warn('[db] 中断状态修复失败', error);
    return 0;
  }
}

/**
 * 只修复某个项目（不传则全部项目）里「卡住很久」的 processing 照片，返回修复张数。
 *
 * - 幂等、轻量：可以放在工作台每次加载时无条件调用；
 * - 不抛错：读库失败只打日志返回 0，绝不阻塞页面；
 * - 只碰超过 STUCK_PROCESSING_MS 的，正在跑的照片不受影响。
 */
export async function repairStuckPhotos(projectId?: string): Promise<number> {
  try {
    const db = await getDB();
    const rows = projectId
      ? await db.getAllFromIndex('photos', IDX.photosByProject, projectId)
      : await db.getAll('photos');
    const now = Date.now();
    const ids = rows.filter((photo) => isStuckProcessing(photo, now)).map((photo) => photo.id);
    return await markInterrupted(ids);
  } catch (error) {
    console.warn('[db] 卡住的照片状态修复失败', error);
    return 0;
  }
}
