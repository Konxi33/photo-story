// src/lib/workbench/__tests__/photo-filter.test.ts
// @vitest-environment jsdom
// 0.9.0：筛选 + 排序（组合生效、排序稳定、排序不覆盖手动顺序）。

import { beforeAll, describe, expect, it } from 'vitest';

import {
  UNASSIGNED_CHAPTER,
  captureTime,
  collectTags,
  countActiveFilters,
  EMPTY_FILTER,
  filterPhotos,
  formatFilterCount,
  isEmptyFilter,
  loadView,
  saveView,
  sanitizeFilter,
  sortPhotos,
  type WorkbenchFilter,
} from '@/lib/workbench/photo-filter';
import type { Photo, PhotoAnalysis, PhotoStatus } from '@/types/domain';

function makePhoto(
  id: string,
  opts: {
    status?: PhotoStatus;
    title?: string;
    story?: string;
    tags?: string[];
    score?: number;
    takenAt?: number;
    createdAt?: number;
    order?: number;
    selected?: boolean;
  } = {},
): Photo {
  const analysis: PhotoAnalysis | undefined =
    opts.title !== undefined || opts.story !== undefined || opts.tags
      ? {
          title: opts.title ?? '',
          story: opts.story ?? '',
          technique: { composition: '', lighting: '', color: '', lens: '', post: '' },
          tags: opts.tags ?? [],
          mood: '',
          alt: '',
          ...(opts.score !== undefined
            ? {
                score: {
                  overall: opts.score,
                  breakdown: { composition: 0, lighting: 0, color: 0, subject: 0, timing: 0, technique: 0 },
                },
              }
            : {}),
        }
      : undefined;

  return {
    id,
    projectId: 'p1',
    order: opts.order ?? 0,
    fileName: `${id}.jpg`,
    mimeType: 'image/jpeg',
    fileSize: 1,
    width: 100,
    height: 100,
    status: opts.status ?? 'idle',
    selected: opts.selected ?? false,
    isEdited: false,
    createdAt: opts.createdAt ?? 1000,
    updatedAt: 0,
    takenAt: opts.takenAt,
    analysis,
  } as Photo;
}

const filter = (patch: Partial<WorkbenchFilter>): WorkbenchFilter => ({ ...EMPTY_FILTER, ...patch });

describe('筛选', () => {
  const photos = [
    makePhoto('a', { status: 'success', title: '桥上，清晨', tags: ['城市', '晨光'], score: 88, story: '正文一', order: 0 }),
    makePhoto('b', { status: 'success', title: '桥下，深夜', tags: ['城市'], score: 74, story: '正文二', order: 1 }),
    makePhoto('c', { status: 'failed', title: '旧标题', tags: ['乡野'], score: 51, story: '', order: 2 }),
    makePhoto('d', { status: 'idle', order: 3 }),
  ];

  it('空筛选返回全部且判定为 isEmptyFilter', () => {
    expect(isEmptyFilter(EMPTY_FILTER)).toBe(true);
    expect(filterPhotos(photos, EMPTY_FILTER)).toHaveLength(4);
    expect(filterPhotos(photos, EMPTY_FILTER)[0]).toBe(photos[0]);
  });

  it('关键词命中标题/正文/标签，不区分大小写', () => {
    expect(filterPhotos(photos, filter({ keyword: '桥' })).map((p) => p.id)).toEqual(['a', 'b']);
    expect(filterPhotos(photos, filter({ keyword: '正文二' })).map((p) => p.id)).toEqual(['b']);
    expect(filterPhotos(photos, filter({ keyword: '乡野' })).map((p) => p.id)).toEqual(['c']);
  });

  it('状态：未生成不含「失败但留着旧内容」的照片', () => {
    expect(filterPhotos(photos, filter({ status: ['none'] })).map((p) => p.id)).toEqual(['d']);
    expect(filterPhotos(photos, filter({ status: ['generated'] })).map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(filterPhotos(photos, filter({ status: ['failed'] })).map((p) => p.id)).toEqual(['c']);
  });

  it('评分：分档与未评分', () => {
    expect(filterPhotos(photos, filter({ score: 'high' })).map((p) => p.id)).toEqual(['a']);
    expect(filterPhotos(photos, filter({ score: 'mid' })).map((p) => p.id)).toEqual(['b']);
    expect(filterPhotos(photos, filter({ score: 'low' })).map((p) => p.id)).toEqual(['c']);
    expect(filterPhotos(photos, filter({ score: 'none' })).map((p) => p.id)).toEqual(['d']);
  });

  it('标签取交集', () => {
    expect(filterPhotos(photos, filter({ tags: ['城市'] })).map((p) => p.id)).toEqual(['a', 'b']);
    expect(filterPhotos(photos, filter({ tags: ['城市', '晨光'] })).map((p) => p.id)).toEqual(['a']);
    expect(filterPhotos(photos, filter({ tags: ['城市', '乡野'] }))).toHaveLength(0);
  });

  it('是否有配文', () => {
    expect(filterPhotos(photos, filter({ withStory: true })).map((p) => p.id)).toEqual(['a', 'b']);
  });

  it('章节筛选：指定章 / 未归章', () => {
    const chapterOf = new Map([
      ['a', 'ch1'],
      ['b', 'ch2'],
    ]);
    expect(filterPhotos(photos, filter({ chapterId: 'ch1' }), { chapterOf }).map((p) => p.id)).toEqual(['a']);
    expect(
      filterPhotos(photos, filter({ chapterId: UNASSIGNED_CHAPTER }), { chapterOf }).map((p) => p.id),
    ).toEqual(['c', 'd']);
  });

  it('条件组合同时生效；旧 keyword 参数（grid 传的）优先', () => {
    const combo = filter({ keyword: '桥', score: 'high', tags: ['城市'] });
    expect(filterPhotos(photos, combo).map((p) => p.id)).toEqual(['a']);
    expect(filterPhotos(photos, filter({ keyword: '桥' }), {}, '深夜').map((p) => p.id)).toEqual(['b']);
  });

  it('计数与文案', () => {
    expect(countActiveFilters(EMPTY_FILTER)).toBe(0);
    expect(countActiveFilters(filter({ keyword: '桥', tags: ['城市'], withStory: true }))).toBe(3);
    expect(formatFilterCount(6, 20)).toBe('筛出 6 / 共 20 张');
    expect(formatFilterCount(20, 20)).toBe('共 20 张');
  });

  it('标签池按出现次数降序去重', () => {
    const tags = collectTags(photos);
    expect(tags.map((t) => t.tag).slice(0, 2)).toEqual(['城市', '乡野']);
    expect(tags.find((t) => t.tag === '城市')?.count).toBe(2);
  });
});

describe('排序', () => {
  const photos = [
    makePhoto('p3', { order: 0, takenAt: 300, score: 70, title: 'C' }),
    makePhoto('p1', { order: 1, takenAt: 100, score: 90, title: 'A' }),
    makePhoto('p2', { order: 2, takenAt: 120, score: 90, title: '' }),
    makePhoto('p4', { order: 3, takenAt: 200, title: 'B' }),
  ];

  it('拍摄时间：EXIF 优先，其次创建时间', () => {
    expect(sortPhotos(photos, 'takenAt-asc').map((p) => p.id)).toEqual(['p1', 'p2', 'p4', 'p3']);
    expect(sortPhotos(photos, 'takenAt-desc').map((p) => p.id)).toEqual(['p3', 'p4', 'p2', 'p1']);
    expect(captureTime(photos[0]!)).toBe(300);
    expect(captureTime(makePhoto('x', { createdAt: 42 }))).toBe(42);
  });

  it('评分：同分保持手动顺序（稳定），未评分永远沉底', () => {
    expect(sortPhotos(photos, 'score-desc').map((p) => p.id)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(sortPhotos(photos, 'score-asc').map((p) => p.id)).toEqual(['p3', 'p1', 'p2', 'p4']);
  });

  it('标题：空标题沉底，不受方向影响', () => {
    expect(sortPhotos(photos, 'title-asc').map((p) => p.id)).toEqual(['p1', 'p4', 'p3', 'p2']);
    expect(sortPhotos(photos, 'title-desc').map((p) => p.id)).toEqual(['p3', 'p4', 'p1', 'p2']);
  });

  it('手动顺序不排序、也不改动原数组', () => {
    const before = photos.map((p) => p.id);
    expect(sortPhotos(photos, 'manual')).toBe(photos);
    sortPhotos(photos, 'score-desc');
    expect(photos.map((p) => p.id)).toEqual(before);
  });

  it('排序结果可再筛选，筛完仍按排序顺序', () => {
    const sorted = sortPhotos(photos, 'score-desc');
    const shown = filterPhotos(sorted, filter({ status: ['generated'] }));
    // 已生成 = 有标题或正文：p1(C?)… p1 标题 A、p3 标题 C、p4 标题 B；p2 只有评分没有文字
    expect(shown.map((p) => p.id)).toEqual(['p1', 'p3', 'p4']);
  });
});

describe('本地持久化', () => {
  // jsdom 环境里 localStorage 可能因不透明源/未配置而缺失，这里放一个内存实现兜底
  const memory = new Map<string, string>();
  const stub = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
    removeItem: (k: string) => void memory.delete(k),
    clear: () => memory.clear(),
  } as unknown as Storage;

  beforeAll(() => {
    if (typeof window !== 'undefined') {
      Object.defineProperty(window, 'localStorage', { value: stub, configurable: true });
    }
  });

  it('保存后能读回；脏数据被清洗成默认值', () => {
    saveView('proj-1', {
      filter: filter({ keyword: '桥', status: ['failed'], score: 'low', tags: ['城市'] }),
      sortId: 'score-desc',
    });
    const back = loadView('proj-1');
    expect(back?.filter.keyword).toBe('桥');
    expect(back?.filter.status).toEqual(['failed']);
    expect(back?.sortId).toBe('score-desc');
    expect(loadView('missing')).toBeNull();
  });

  it('sanitizeFilter 丢弃非法枚举值与非法排序 id', () => {
    const dirty = sanitizeFilter({
      keyword: 5,
      preset: 'nope',
      status: ['failed', 'oops'],
      score: 'huge',
      tags: ['a', 3],
      withStory: 'yes',
    });
    expect(dirty).toEqual({ ...EMPTY_FILTER, status: ['failed'], tags: ['a'] });
    window.localStorage.setItem('ps:workbench:view:bad', JSON.stringify({ filter: {}, sortId: 'x' }));
    expect(loadView('bad')?.sortId).toBe('manual');
  });
});
