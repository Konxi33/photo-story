// src/lib/export/__tests__/cover-height.test.ts
// 回归：封面照片的高度既要把整页填满，又不能把封面顶成两页。
//
// 历史：0.8.4 时下界写死 60mm，A5 横版版心只有约 104mm，60mm 照片 + 14mm 间距 +
// 约 60mm 标题块 > 104mm，封面被拆成两页 → 改成 Math.max(28, Math.min(148, contentH - 96))。
// 0.8.9：写死高度会让封面底部空 46mm（版心只用 82%），改成 flex 子项：
// 照片 flex:1 吃满剩余高度，只留一个跟着版心走的 min-height 兜底。
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({
  AssetRepository: { get: vi.fn().mockResolvedValue(null) },
}));

import { DEFAULT_EXPORT_SETTINGS } from '@/config/app';
import { exportContentHeightCm } from '@/lib/export/metrics';
import { buildAlbumHtml } from '@/lib/export/pdf';
import type { ExportSettings, Photo, Project } from '@/types/domain';

const project = {
  id: 'p',
  name: '雨夜面馆',
  description: '',
  createdAt: 1,
  updatedAt: 1,
} as unknown as Project;

const settings = (patch: Partial<ExportSettings>): ExportSettings => ({
  ...DEFAULT_EXPORT_SETTINGS,
  ...patch,
});

/** 取 .cover-photo 的 min-height（mm）与是否 flex 撑满 */
const coverPhotoRule = (html: string): { minHeightMm: number; flexGrow: boolean } => {
  const match = html.match(/\.cover-photo \{[^}]*\}/);
  if (!match) throw new Error('封面 CSS 里没找到 .cover-photo 规则');
  const rule = match[0];
  const min = rule.match(/min-height:(\d+)mm/);
  if (!min) throw new Error('.cover-photo 缺少 min-height');
  return { minHeightMm: Number(min[1]), flexGrow: /flex:1 1 auto/.test(rule) };
};

describe('封面照片高度', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('照片用 flex 吃满剩余高度（不再写死高度，否则底部会空出一块）', async () => {
    const html = await buildAlbumHtml({
      project,
      photos: [],
      settings: settings({ paperSize: 'a4', orientation: 'portrait' }),
    });
    const rule = coverPhotoRule(html);
    expect(rule.flexGrow).toBe(true);
    // 写死高度会顶掉 flex 的效果，这是本 bug 的原始形态
    expect(html).not.toMatch(/\.cover-photo \{[^}]*[^-]height:\d+mm/);
  });

  it('A5 横版下 min-height 取自版心 40%，不超一页', async () => {
    const a5Landscape = settings({ paperSize: 'a5', orientation: 'landscape' });
    const html = await buildAlbumHtml({ project, photos: [], settings: a5Landscape });

    const contentH = exportContentHeightCm(a5Landscape) * 10;
    const expected = Math.max(40, Math.round(contentH * 0.4));
    const { minHeightMm } = coverPhotoRule(html);
    expect(minHeightMm).toBe(expected);
    // min-height + 14mm 间距 + 标题块（约 60mm）必须装得下一页
    expect(minHeightMm + 14 + 60).toBeLessThanOrEqual(Math.round(contentH) + 20);
  });

  it('A4 竖版 min-height 约为版心的四成（约 101mm）', async () => {
    const a4Portrait = settings({ paperSize: 'a4', orientation: 'portrait' });
    const html = await buildAlbumHtml({ project, photos: [], settings: a4Portrait });
    const contentH = Math.round(exportContentHeightCm(a4Portrait) * 10);
    expect(coverPhotoRule(html).minHeightMm).toBe(Math.max(40, Math.round(contentH * 0.4)));
  });

  it('封面整块设为不可跨页（break-inside: avoid）', async () => {
    const html = await buildAlbumHtml({
      project,
      photos: [] as Photo[],
      settings: settings({ paperSize: 'a5', orientation: 'landscape' }),
    });
    const coverRule = html.match(/\.cover \{[^}]*\}/);
    expect(coverRule).not.toBeNull();
    expect(coverRule?.[0]).toContain('break-inside:avoid');
  });
});
