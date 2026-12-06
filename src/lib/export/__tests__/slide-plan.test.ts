// src/lib/export/__tests__/slide-plan.test.ts
// 1.0.0：PPT book 版式「图片与文字不相互压」的回归测试。
//
// 为什么钉这几条：图片会被撑成「格子即取景框」，而画布算文字的 y 时按的是
// 图片自然高度 —— 横图撑高会盖住标题，竖图只占格框又会让文字停在半页下面。
// 两种都实测出现过：16:9 的 slide-full 每页标题压照片 0.5in，竖图那页正文
// 被挤到 9pt、页底空出一大块。所以这里直接量坐标：文字块必须整体落在图片
// 下沿之下，且不越过版心底。
import { describe, expect, it } from 'vitest';
import { planSlide } from '@/lib/export/slide-plan';
import type { PageLayout } from '@/lib/export/layout';
import type { ExportSettings, Photo } from '@/types/domain';

const photo = (width: number, height: number): Photo =>
  ({
    id: 'p1',
    projectId: 'proj',
    order: 0,
    fileName: 'a.jpg',
    mimeType: 'image/jpeg',
    fileSize: 1,
    width,
    height,
    status: 'success',
    selected: true,
    isEdited: false,
    createdAt: 0,
    updatedAt: 0,
    analysis: {
      title: '雨夜面馆',
      story: '雨下到七点，街上的人少了一半，面馆的灯还亮着。',
      technique: { composition: '', lighting: '', color: '', lens: '', post: '' },
      tags: ['雨夜'],
      mood: '',
      alt: '',
    },
  }) as unknown as Photo;

const settings = {
  includeCover: true,
  includeOverview: false,
  includeStory: true,
  includeTechnique: false,
  includeTags: true,
  includeMood: false,
  includeAlt: false,
  includeScoreDetail: false,
  pageBreakPerPhoto: true,
  layout: 'loose',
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
  frame: 'none',
  watermark: false,
  useCanvas: true,
  useGrid: true,
  blocks: ['index', 'title', 'image', 'caption', 'story', 'params', 'tags'],
  grid: { cols: 12, rows: 24, items: [] },
} as unknown as ExportSettings;

/** slide-full：图占上方 16×7，标题与正文压在下面两行 */
const fullLayout: PageLayout = {
  cols: 16,
  rows: 9,
  items: [
    { id: 'image', col: 0, row: 0, colSpan: 16, rowSpan: 7 },
    { id: 'title', col: 0, row: 7, colSpan: 9, rowSpan: 1 },
    { id: 'story', col: 0, row: 8, colSpan: 16, rowSpan: 1 },
  ],
};

const SLIDE = { w: 13.333, h: 7.5, margin: 0.55 };

function plan(width = 4000, height = 2667) {
  return planSlide({
    photo: photo(width, height),
    index: 1,
    layout: fullLayout,
    settings,
    slide: SLIDE,
    edition: 'photobook',
    scale: 1,
    photoRatio: 1,
  });
}

describe('slide-plan 图片与文字边界', () => {
  it.each([
    ['横图 3:2', 4000, 2667],
    ['竖图 2:3', 2667, 4000],
    ['方图 1:1', 3000, 3000],
  ])('%s 的文字全部落在图片下沿之下', (_name, width, height) => {
    const result = plan(width, height);
    const image = result.boxes.find((box) => box.id === 'image');
    expect(image).toBeTruthy();
    const bottom = image!.y + image!.h;
    const texts = result.boxes.filter((box) => box.id !== 'image');
    expect(texts.length).toBeGreaterThan(0);
    for (const box of texts) {
      expect(box.y).toBeGreaterThanOrEqual(bottom - 0.01);
    }
  });

  it('文字不会被推到版心底之外', () => {
    const pageBottom = SLIDE.margin + (SLIDE.h - SLIDE.margin * 2);
    for (const [width, height] of [
      [4000, 2667],
      [2667, 4000],
      [3000, 3000],
    ]) {
      const result = plan(width, height);
      for (const box of result.boxes) {
        expect(box.y + box.h).toBeLessThanOrEqual(pageBottom + 0.01);
      }
    }
  });

  it('图片按格框撑满（取景框），不按原图比例留白', () => {
    const result = plan(4000, 2667);
    const image = result.boxes.find((box) => box.id === 'image')!;
    // slide-full 的图块占 16 列 × 7 行，撑满后接近 12.2 × 5.4in
    expect(image.w).toBeGreaterThan(11.5);
    expect(image.h).toBeGreaterThan(4.5);
  });
});
