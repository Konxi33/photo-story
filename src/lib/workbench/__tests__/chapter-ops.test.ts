// src/lib/workbench/__tests__/chapter-ops.test.ts
// 0.9.0：工作台章节操作（挪章不重复、建章、清理空章）。

import { describe, expect, it } from 'vitest';

import {
  assignPhotos,
  chapterLabel,
  chapterMap,
  createChapterWithPhotos,
  describeMove,
  pruneChapters,
  removePhotos,
  summarizeChapters,
} from '@/lib/workbench/chapter-ops';
import type { BookChapter } from '@/lib/book/store';

const chapters = (): BookChapter[] => [
  { id: 'c1', title: '清晨', note: '', photoIds: ['a', 'b'] },
  { id: 'c2', title: '', note: '', photoIds: ['c'] },
];

let seq = 0;
const makeChapter = (title: string, ids: string[]): BookChapter => ({
  id: `new-${(seq += 1)}`,
  title,
  note: '',
  photoIds: ids,
});

describe('章节操作', () => {
  it('挪章：先从原章摘掉，再追加到目标章末尾（不重复）', () => {
    const next = assignPhotos(chapters(), 'c2', ['a', 'c']);
    expect(next[0]!.photoIds).toEqual(['b']);
    expect(next[1]!.photoIds).toEqual(['c', 'a']);
  });

  it('目标章不存在时原样返回', () => {
    const before = chapters();
    expect(assignPhotos(before, 'nope', ['a'])).toBe(before);
  });

  it('空列表不产生新数组', () => {
    const before = chapters();
    expect(assignPhotos(before, 'c1', [])).toBe(before);
  });

  it('取消章节归属', () => {
    const next = removePhotos(chapters(), ['a', 'c']);
    expect(next.map((c) => c.photoIds)).toEqual([['b'], []]);
  });

  it('新建章节并把照片直接放进去（同时从旧章摘掉）', () => {
    const { chapters: next, id } = createChapterWithPhotos(chapters(), '  深夜  ', ['b'], makeChapter);
    expect(next).toHaveLength(3);
    const created = next.find((c) => c.id === id)!;
    expect(created.title).toBe('深夜');
    expect(created.photoIds).toEqual(['b']);
    expect(next[0]!.photoIds).toEqual(['a']);
  });

  it('章名超长被截断，章节显示名带序号兜底', () => {
    const { chapters: next } = createChapterWithPhotos(chapters(), '长'.repeat(40), [], makeChapter);
    expect(Array.from(next[2]!.title).length).toBe(24);
    expect(chapterLabel('', 1)).toBe('第 2 章');
    expect(chapterLabel('清晨', 0)).toBe('清晨');
  });

  it('章汇总带张数；photo → chapter 映射取第一次出现', () => {
    const dup: BookChapter[] = [
      { id: 'c1', title: 'A', note: '', photoIds: ['a'] },
      { id: 'c2', title: 'B', note: '', photoIds: ['a', 'b'] },
    ];
    expect(summarizeChapters(dup).map((c) => c.count)).toEqual([1, 2]);
    expect(chapterMap(dup).get('a')).toBe('c1');
  });

  it('清洗：去掉已删除的照片与重复 id，丢掉空章但保留有标题的章', () => {
    const dirty: BookChapter[] = [
      { id: 'c1', title: 'A', note: '', photoIds: ['a', 'zz', 'a'] },
      { id: 'c2', title: '', note: '', photoIds: ['zz'] },
      { id: 'c3', title: '留着', note: '', photoIds: [] },
    ];
    const cleaned = pruneChapters(dirty, new Set(['a']));
    expect(cleaned.map((c) => c.id)).toEqual(['c1', 'c3']);
    expect(cleaned[0]!.photoIds).toEqual(['a']);
  });

  it('移入文案', () => {
    expect(describeMove(1, '清晨')).toBe('把这张照片移入「清晨」');
    expect(describeMove(3, '清晨')).toBe('把选中的 3 张移入「清晨」');
  });
});
