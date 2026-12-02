// src/lib/export/__tests__/photo-layout.test.ts
// 0.8.10：照片页「自适应重排」的单元测试。
// 这一层决定了导出的照片页长什么样，所以要钉住四条底线：
//   1. 没内容的块不渲染、不占位（旧的积木格会留下大洞）
//   2. 照片最多占版心高 62%（再大就把正文挤没了）
//   3. 块之间绝不重叠、绝不越出版心（重叠是 0.8.10 之前修过的真事故）
//   4. 竖构图靠左贴边，不居中悬空
import { describe, expect, it } from 'vitest';
import {
  COL_GUTTER_CM,
  FLOW_GAP_CM,
  IMAGE_MAX_RATIO,
  planPhotoFlow,
  type PhotoFlowCell,
  type PhotoFlowInput,
} from '@/lib/export/photo-layout';
import type { PhotoBlockId } from '@/lib/export/blocks';
import type { ExportSettings, Photo, PhotoAnalysis } from '@/types/domain';

const CONTENT_CM = 16.6;
const PAGE_H_CM = 25.28;

const technique = {
  composition: '三分法',
  lighting: '暖光',
  color: '偏黄',
  lens: '35mm',
  post: '轻调',
};

const fullAnalysis = (): PhotoAnalysis => ({
  title: '雨夜面馆',
  story: '雨是从傍晚六点开始下的，起初只是屋檐上零星的几点，后来整条街都被水汽泡得发亮。',
  technique,
  tags: ['雨夜', '街边', '暖光'],
  mood: '安静',
  alt: '夜里面馆的灯还亮着',
  score: {
    overall: 82,
    breakdown: { composition: 84, lighting: 81, color: 63, subject: 80, timing: 82, technique: 79 },
  },
});

const photoOf = (analysis: PhotoAnalysis, patch: Partial<Photo> = {}): Photo =>
  ({
    id: 'p1',
    projectId: 'proj',
    order: 0,
    fileName: 'a.jpg',
    mimeType: 'image/jpeg',
    fileSize: 1024,
    width: 4000,
    height: 2667,
    status: 'success',
    selected: true,
    isEdited: false,
    createdAt: 0,
    updatedAt: 0,
    analysis,
    ...patch,
  }) as unknown as Photo;

function settings(patch: Partial<ExportSettings> = {}): ExportSettings {
  return {
    includeCover: true,
    includeOverview: false,
    includeStory: true,
    includeTechnique: true,
    includeTags: true,
    includeMood: true,
    includeAlt: true,
    pageBreakPerPhoto: true,
    layout: 'compact',
    imageQuality: 'high',
    overviewColumns: 3,
    includeSkipped: false,
    showHeader: true,
    orientation: 'portrait',
    margins: 'normal',
    bodyColumns: 1,
    lineSpacing: 1.6,
    showIndex: true,
    paperSize: 'a4',
    gutter: 0,
    captionUnderImage: true,
    captionStyle: 'title',
    includeScoreDetail: false,
    frame: 'none',
    watermark: false,
    useCanvas: true,
    blocks: [
      'index',
      'title',
      'image',
      'story',
      'score',
      'advice',
      'params',
      'exif',
      'tags',
      'mood',
      'technique',
      'alt',
      'category',
    ],
    grid: { cols: 12, rows: 24, items: [] },
    ...patch,
  } as ExportSettings;
}

// 和真实项目里画布一致的分栏（title/index 通栏、image 通栏、右侧四块窄栏）
const items: { id: PhotoBlockId; col: number; row: number; colSpan: number }[] = [
  { id: 'index', col: 0, row: 0, colSpan: 1 },
  { id: 'title', col: 0, row: 0, colSpan: 12 },
  { id: 'image', col: 0, row: 1, colSpan: 12 },
  { id: 'story', col: 0, row: 11, colSpan: 8 },
  { id: 'score', col: 8, row: 11, colSpan: 4 },
  { id: 'advice', col: 8, row: 15, colSpan: 4 },
  { id: 'params', col: 0, row: 17, colSpan: 4 },
  { id: 'exif', col: 4, row: 17, colSpan: 4 },
  { id: 'tags', col: 8, row: 18, colSpan: 4 },
  { id: 'mood', col: 8, row: 19, colSpan: 4 },
  { id: 'technique', col: 0, row: 20, colSpan: 8 },
  { id: 'alt', col: 8, row: 20, colSpan: 4 },
  { id: 'category', col: 0, row: 23, colSpan: 12 },
];

const plan = (patch: Partial<PhotoFlowInput> = {}) =>
  planPhotoFlow({
    photo: photoOf(fullAnalysis()),
    settings: settings(),
    items,
    cols: 12,
    contentCm: CONTENT_CM,
    pageHeightCm: PAGE_H_CM,
    aspect: 3 / 2,
    ...patch,
  });

const overlapping = (cells: PhotoFlowCell[]): [PhotoFlowCell, PhotoFlowCell][] => {
  const hits: [PhotoFlowCell, PhotoFlowCell][] = [];
  for (let i = 0; i < cells.length; i += 1) {
    for (let j = i + 1; j < cells.length; j += 1) {
      const a = cells[i];
      const b = cells[j];
      const dx = Math.min(a.leftCm + a.widthCm, b.leftCm + b.widthCm) - Math.max(a.leftCm, b.leftCm);
      const dy = Math.min(a.topCm + a.heightCm, b.topCm + b.heightCm) - Math.max(a.topCm, b.topCm);
      if (dx > 0.02 && dy > 0.02) hits.push([a, b]);
    }
  }
  return hits;
};

describe('planPhotoFlow', () => {
  it('没内容的块不渲染也不占位', () => {
    const bare = photoOf({ title: '空标题', story: '只有正文' } as PhotoAnalysis);
    const res = plan({ photo: bare });
    const ids = res.cells.map((c) => c.id);

    expect(res.fits).toBe(true);
    // score / advice / technique / exif / tags / mood / alt 都没有内容
    for (const gone of ['score', 'advice', 'technique', 'exif', 'tags', 'mood', 'alt'] as PhotoBlockId[]) {
      expect(ids).not.toContain(gone);
      expect([...res.empty, ...res.dropped]).toContain(gone);
    }
    // 照片与正文必须在
    expect(ids).toContain('image');
    expect(ids).toContain('story');
  });

  it('照片高度不超过版心高的 62%', () => {
    const portrait = plan({ aspect: 2 / 3 });
    expect(portrait.imageHeightCm).toBeLessThanOrEqual(PAGE_H_CM * IMAGE_MAX_RATIO + 0.01);
    expect(portrait.imageWidthCm).toBeLessThanOrEqual(CONTENT_CM + 0.01);
  });

  it('内容不多时把余量喂给照片，横图撑满版心宽', () => {
    const landscape = plan({ aspect: 3 / 2 });
    expect(landscape.imageWidthCm).toBeGreaterThan(CONTENT_CM - FLOW_GAP_CM - 0.01);
  });

  it('块之间不重叠，也不越出版心', () => {
    for (const aspect of [3 / 2, 2 / 3, 4 / 3, 1]) {
      const res = plan({ aspect });
      expect(overlapping(res.cells)).toEqual([]);
      for (const cell of res.cells) {
        expect(cell.leftCm).toBeGreaterThanOrEqual(-0.01);
        expect(cell.leftCm + cell.widthCm).toBeLessThanOrEqual(CONTENT_CM + 0.01);
        expect(cell.topCm).toBeGreaterThanOrEqual(-0.01);
        expect(cell.topCm + cell.heightCm).toBeLessThanOrEqual(PAGE_H_CM + 0.01);
      }
    }
  });

  it('竖构图照片靠左贴边，不居中悬空', () => {
    const res = plan({ aspect: 2 / 3 });
    const image = res.cells.find((c) => c.id === 'image')!;
    expect(res.imageAlignedLeft).toBe(true);
    // 左侧只留半条栏缝，照片不再被推到中间
    expect(image.leftCm).toBeLessThanOrEqual(COL_GUTTER_CM / 2 + 0.01);
    expect(image.widthCm).toBeLessThan(CONTENT_CM - 1);
  });

  it('正文很长时宁可字小一档，也不把正文删掉', () => {
    const long = photoOf({ ...fullAnalysis(), story: '雨是从傍晚六点开始下的，整条街都被水汽泡得发亮，路灯在积水里碎成一片。'.repeat(24) });
    const res = plan({ photo: long });

    expect(res.fits).toBe(true);
    expect(res.cells.map((c) => c.id)).toContain('story');
    expect(res.dropped).not.toContain('story');
    expect(res.dropped).not.toContain('technique');
  });

  it('让块时优先让掉附注类（mood/alt/tags），不动正文与照片', () => {
    const res = plan({ aspect: 2 / 3, pageHeightCm: 16 });
    const ids = res.cells.map((c) => c.id);

    expect(ids).toContain('image');
    expect(ids).toContain('story');
    expect(res.dropped).not.toContain('story');
  });
});
