// src/lib/workbench/__tests__/batch-select.test.ts
// 0.8.9：勾选任意照片 → 「重新生成所选」的纯逻辑。

import { describe, expect, it } from 'vitest';

import {
  describeRegenerateConfirm,
  formatSelectionSummary,
  hasGeneratedContent,
  planRegenerate,
  planRegenerateAll,
  planSelectedRegenerate,
  summarizeSelection,
  visiblePhotoIds,
  type PhotoFilterKey,
} from '@/lib/workbench/batch-select';
import type { Photo, PhotoAnalysis, PhotoStatus } from '@/types/domain';

function makePhoto(
  id: string,
  opts: {
    status?: PhotoStatus;
    selected?: boolean;
    title?: string;
    story?: string;
    fileName?: string;
    tags?: string[];
  } = {},
): Photo {
  const analysis: PhotoAnalysis | undefined =
    opts.title || opts.story
      ? {
          title: opts.title ?? '',
          story: opts.story ?? '',
          technique: {
            composition: '',
            lighting: '',
            color: '',
            lens: '',
            post: '',
          },
          tags: opts.tags ?? [],
          mood: '',
          alt: '',
        }
      : undefined;

  return {
    id,
    projectId: 'p1',
    order: 0,
    fileName: opts.fileName ?? `${id}.jpg`,
    mimeType: 'image/jpeg',
    fileSize: 1,
    width: 100,
    height: 100,
    status: opts.status ?? 'idle',
    selected: opts.selected ?? false,
    isEdited: false,
    analysis,
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('visiblePhotoIds', () => {
  const photos = [
    makePhoto('a', { status: 'success', title: '雨夜的站台' }),
    makePhoto('b', { status: 'failed', fileName: 'street-02.jpg' }),
    makePhoto('c', { status: 'idle', title: '清晨的巷子', tags: ['街拍'] }),
  ];

  it('筛选 + 关键字都生效时只返回看得见的', () => {
    expect(visiblePhotoIds(photos, 'all', '')).toEqual(['a', 'b', 'c']);
    expect(visiblePhotoIds(photos, 'success', '')).toEqual(['a']);
    expect(visiblePhotoIds(photos, 'all', '巷子')).toEqual(['c']);
    expect(visiblePhotoIds(photos, 'success', '巷子')).toEqual([]);
    expect(visiblePhotoIds(photos, 'all', 'street')).toEqual(['b']);
    expect(visiblePhotoIds(photos, 'all', '街拍')).toEqual(['c']);
  });

  it('已选筛选只看勾选的照片', () => {
    const picked = photos.map((p) => ({ ...p, selected: p.id === 'c' }));
    expect(visiblePhotoIds(picked, 'selected' as PhotoFilterKey, '')).toEqual(['c']);
  });
});

describe('hasGeneratedContent', () => {
  it('成功的照片算已有内容', () => {
    expect(hasGeneratedContent(makePhoto('a', { status: 'success' }))).toBe(true);
  });

  it('失败但留着上次文案的也算，避免悄悄覆盖', () => {
    expect(hasGeneratedContent(makePhoto('a', { status: 'failed', title: '旧标题' }))).toBe(true);
    expect(hasGeneratedContent(makePhoto('a', { status: 'failed', story: '旧正文' }))).toBe(true);
  });

  it('空白照片不算', () => {
    expect(hasGeneratedContent(makePhoto('a', { status: 'idle' }))).toBe(false);
    expect(hasGeneratedContent(makePhoto('a', { status: 'failed', title: '   ' }))).toBe(false);
  });
});

describe('summarizeSelection / formatSelectionSummary', () => {
  it('统计勾选与其中已生成的张数', () => {
    const photos = [
      makePhoto('a', { selected: true, status: 'success' }),
      makePhoto('b', { selected: true, status: 'failed', title: '旧标题' }),
      makePhoto('c', { selected: true, status: 'idle' }),
      makePhoto('d', { status: 'success' }),
    ];
    expect(summarizeSelection(photos)).toEqual({ selected: 3, generated: 2 });
    expect(formatSelectionSummary({ selected: 3, generated: 2 })).toBe(
      '已选 3 张 · 其中 2 张已生成',
    );
    expect(formatSelectionSummary({ selected: 2, generated: 0 })).toBe('已选 2 张');
    expect(formatSelectionSummary({ selected: 0, generated: 0 })).toBe('');
  });
});

describe('planRegenerate', () => {
  const photos = [
    makePhoto('a', { status: 'success', title: '雨夜的站台' }),
    makePhoto('b', { status: 'success', title: '清晨的巷子' }),
    makePhoto('c', { status: 'failed' }),
    makePhoto('d', { status: 'idle' }),
  ];

  it('不看状态：勾中的成功/失败/待处理全都进目标', () => {
    const plan = planRegenerate(photos, ['a', 'c', 'd']);
    expect(plan.ids).toEqual(['a', 'c', 'd']);
    expect(plan.targets.map((p) => p.id)).toEqual(['a', 'c', 'd']);
  });

  it('保持列表顺序，不按传入的 id 顺序', () => {
    const plan = planRegenerate(photos, ['d', 'b']);
    expect(plan.ids).toEqual(['b', 'd']);
  });

  it('unknown id 被忽略，重复 id 不会重跑两次', () => {
    const plan = planRegenerate(photos, ['b', 'b', 'nope']);
    expect(plan.ids).toEqual(['b']);
  });

  it('existingTitles 只收未勾选的照片，且去重、去空白', () => {
    const withDup = [
      ...photos,
      makePhoto('e', { status: 'success', title: '  雨夜的站台 ' }),
      makePhoto('f', { status: 'success', title: '   ' }),
    ];
    const plan = planRegenerate(withDup, ['b']);
    // a 是未勾选的，e 与 a 同名，去重后只留一条
    expect(plan.existingTitles).toEqual(['雨夜的站台']);
  });

  it('全部勾选时 existingTitles 为空', () => {
    const plan = planRegenerate(photos, photos.map((p) => p.id));
    expect(plan.existingTitles).toEqual([]);
    expect(plan.generatedCount).toBe(2);
  });
});

describe('planSelectedRegenerate / planRegenerateAll', () => {
  it('只取有勾选的照片（含 idle）', () => {
    const photos = [
      makePhoto('a', { selected: true, status: 'success', title: '甲' }),
      makePhoto('b', { selected: false, status: 'success', title: '乙' }),
      makePhoto('c', { selected: true, status: 'idle' }),
    ];
    const plan = planSelectedRegenerate(photos);
    expect(plan.ids).toEqual(['a', 'c']);
    expect(plan.generatedCount).toBe(1);
    expect(plan.existingTitles).toEqual(['乙']);
  });

  it('一键重生成仍是「成功 + 失败」，不含待处理', () => {
    const photos = [
      makePhoto('a', { status: 'success' }),
      makePhoto('b', { status: 'failed' }),
      makePhoto('c', { status: 'idle' }),
    ];
    expect(planRegenerateAll(photos).ids).toEqual(['a', 'b']);
  });
});

describe('describeRegenerateConfirm', () => {
  it('全是空白照片不弹确认', () => {
    const plan = planRegenerate([makePhoto('a', { status: 'idle' })], ['a']);
    const copy = describeRegenerateConfirm(plan);
    expect(copy.needed).toBe(false);
    expect(copy.title).toContain('1 张');
    expect(copy.description).toContain('不会覆盖');
  });

  it('含已生成的照片要确认，并说明张数与覆盖', () => {
    const photos = [
      makePhoto('a', { status: 'success', title: '甲' }),
      makePhoto('b', { status: 'success', title: '乙' }),
      makePhoto('c', { status: 'idle' }),
    ];
    const copy = describeRegenerateConfirm(planRegenerate(photos, ['a', 'b', 'c']));
    expect(copy.needed).toBe(true);
    expect(copy.title).toBe('重新生成所选的 3 张照片？');
    expect(copy.description).toContain('其中 2 张已有标题与正文');
    expect(copy.description).toContain('其余 1 张');
    expect(copy.description).toContain('覆盖');
  });

  it('全部都已生成时换一种说法', () => {
    const photos = [
      makePhoto('a', { status: 'success' }),
      makePhoto('b', { status: 'failed', title: '旧' }),
    ];
    const copy = describeRegenerateConfirm(planRegenerate(photos, ['a', 'b']));
    expect(copy.needed).toBe(true);
    expect(copy.description).toContain('这 2 张都已有标题与正文');
  });

  it('空计划不出文案', () => {
    const copy = describeRegenerateConfirm(planRegenerate([], []));
    expect(copy.needed).toBe(false);
    expect(copy.title).toBe('');
  });
});
