// src/lib/export/__tests__/cover-height.test.ts
// 回归：A5 横版封面的照片高度不能把封面顶成两页。
// 以前下界是 60mm（Math.max(60, contentH - 96)），A5 横版版心只有约 104mm，
// 60mm 照片 + 14mm 间距 + 约 60mm 标题块 > 104mm，封面被拆成两页。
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

const coverPhotoHeightMm = (html: string): number => {
  const match = html.match(/\.cover-photo \{[^}]*height:(\d+)mm/);
  if (!match) throw new Error('封面 CSS 里没找到 .cover-photo 高度');
  return Number(match[1]);
};

describe('封面照片高度', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('A5 横版下照片高度取到下限 28mm，不再被抬到 60mm', async () => {
    const a5Landscape = settings({ paperSize: 'a5', orientation: 'landscape' });
    const html = await buildAlbumHtml({ project, photos: [], settings: a5Landscape });

    const contentH = exportContentHeightCm(a5Landscape) * 10;
    const expected = Math.max(28, Math.min(148, Math.round(contentH - 96)));
    expect(coverPhotoHeightMm(html)).toBe(expected);
    expect(coverPhotoHeightMm(html)).toBe(28);
    // 留白 + 照片必须装得下一页版心
    expect(coverPhotoHeightMm(html) + 96).toBeLessThanOrEqual(Math.round(contentH) + 20);
  });

  it('A4 竖版仍用 148mm 上限（版面够大，不该被改小）', async () => {
    const a4Portrait = settings({ paperSize: 'a4', orientation: 'portrait' });
    const html = await buildAlbumHtml({ project, photos: [], settings: a4Portrait });
    expect(coverPhotoHeightMm(html)).toBe(148);
  });

  it('A5 竖版按版心留白算，不超一页', async () => {
    const a5Portrait = settings({ paperSize: 'a5', orientation: 'portrait' });
    const html = await buildAlbumHtml({ project, photos: [], settings: a5Portrait });
    const contentH = Math.round(exportContentHeightCm(a5Portrait) * 10);
    expect(coverPhotoHeightMm(html)).toBe(
      Math.max(28, Math.min(148, contentH - 96)),
    );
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
