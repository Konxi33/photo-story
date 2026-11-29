// src/lib/export/__tests__/chapter-heading.test.ts
// 0.8.5：章头不该把章号印两遍。
// 用户把章节命名成「第 1 章」，或者章节没起名（默认就是「第 N 章」）时，
// Word 章头会印成「第 01 章 第 1 章」，PDF 章头/章扉页也会重复一行。这里锁住判定。
import { describe, expect, it } from 'vitest';
import { looksLikeChapterNumber, chapterNumber } from '@/lib/export/typography';

describe('章号重复判定', () => {
  it('章名就是章号时不再叠一行章号', () => {
    for (const title of ['第 1 章', '第1章', '第一章', '第 01 章', '第十章', '第 １２ 章']) {
      expect(looksLikeChapterNumber(title)).toBe(true);
    }
  });

  it('正常章名照旧印章号', () => {
    for (const title of ['雨夜面馆', '7月15日', '第一章 雨', '街头', '第 1 章 雨夜', '']) {
      expect(looksLikeChapterNumber(title)).toBe(false);
    }
  });

  it('默认章号与判定口径一致', () => {
    expect(chapterNumber(1)).toBe('第 01 章');
    expect(looksLikeChapterNumber(chapterNumber(1))).toBe(true);
  });
});
