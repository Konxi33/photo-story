// src/lib/workbench/chapter-ops.ts
// 0.9.0：工作台里的章节操作（纯逻辑）。
//
// 章节归属存在 book 层（`ps:book` → Book.chapters[].photoIds），不在 Photo 对象上。
// 一张照片在同一章里只会出现一次；挪章时先从所有章里摘掉，再塞进目标章 ——
// 否则同一张照片会同时挂在两章，成书时重复出现。

import type { BookChapter } from '@/lib/book/store';

export const CHAPTER_TITLE_MAX = 24;

export interface ChapterSummary {
  id: string;
  /** 原始标题（可能为空） */
  title: string;
  /** 展示用：空标题显示「未命名章节」 */
  label: string;
  count: number;
}

export function chapterLabel(title: string, index: number): string {
  const t = title.trim();
  return t || `第 ${index + 1} 章`;
}

export function summarizeChapters(chapters: BookChapter[]): ChapterSummary[] {
  return chapters.map((chapter, index) => ({
    id: chapter.id,
    title: chapter.title,
    label: chapterLabel(chapter.title, index),
    count: chapter.photoIds.length,
  }));
}

/** 照片 id → 章节 id（同一张照片若在旧数据里挂了多章，取第一次出现的章） */
export function chapterMap(chapters: BookChapter[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const chapter of chapters) {
    for (const photoId of chapter.photoIds) {
      if (!map.has(photoId)) map.set(photoId, chapter.id);
    }
  }
  return map;
}

/** 从所有章节里去掉这些照片（取消归属 / 挪章前调用） */
export function removePhotos(chapters: BookChapter[], photoIds: Iterable<string>): BookChapter[] {
  const drop = new Set(photoIds);
  return chapters.map((chapter) => ({
    ...chapter,
    photoIds: chapter.photoIds.filter((id) => !drop.has(id)),
  }));
}

/**
 * 把照片挪进某章。照片会先从其它章里摘掉；目标章不存在时原样返回。
 * 已经在目标章里的照片不重复追加，并保留它在目标章里的位置（只在末尾补真正新增的）。
 */
export function assignPhotos(
  chapters: BookChapter[],
  chapterId: string,
  photoIds: string[],
): BookChapter[] {
  const target = chapters.find((chapter) => chapter.id === chapterId);
  if (!target) return chapters;
  const moving = photoIds.filter(Boolean);
  if (moving.length === 0) return chapters;
  const already = new Set(target.photoIds);
  const appended = moving.filter((id, index) => !already.has(id) && moving.indexOf(id) === index);
  const movingSet = new Set(moving);
  return chapters.map((chapter) =>
    chapter.id === chapterId
      ? { ...chapter, photoIds: [...chapter.photoIds, ...appended] }
      : { ...chapter, photoIds: chapter.photoIds.filter((id) => !movingSet.has(id)) },
  );
}

/** 新章直接接收照片（照片会先从其它章里摘掉） */
export function createChapterWithPhotos(
  chapters: BookChapter[],
  title: string,
  photoIds: string[],
  makeChapter: (title: string, ids: string[]) => BookChapter,
): { chapters: BookChapter[]; id: string } {
  const name = title.trim().slice(0, CHAPTER_TITLE_MAX);
  const moving = photoIds.filter(Boolean);
  const created = makeChapter(name, [...moving]);
  const cleared = removePhotos(chapters, moving);
  return { chapters: [...cleared, created], id: created.id };
}

/** 用当前照片列表清洗章节：去掉已删除的照片 id、丢掉空章 */
export function pruneChapters(chapters: BookChapter[], validIds: Set<string>): BookChapter[] {
  return chapters
    .map((chapter) => ({
      ...chapter,
      photoIds: chapter.photoIds.filter((id, index, list) => validIds.has(id) && list.indexOf(id) === index),
    }))
    .filter((chapter) => chapter.photoIds.length > 0 || chapter.title.trim() !== '');
}

export function describeMove(count: number, label: string): string {
  return count === 1 ? `把这张照片移入「${label}」` : `把选中的 ${count} 张移入「${label}」`;
}
