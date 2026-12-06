import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_EXPORT_SETTINGS } from '@/config/app';
import type { ExportSettings, Photo, Project } from '@/types/domain';
import { fitText, makeFont, measureHeightMm, normalizeText } from '../text-measure';
import { exportToPptx, fitPptBlock, splitPptText } from '../pptx';
import { buildGridPhotoPage } from '../pdf-grid';
import { bodyFontOption } from '../bookStyle';

// 只捕获绘图调用，不创建真实 Office、不访问资产/用户目录。
vi.mock('@/lib/db', () => ({ AssetRepository: { get: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../output', () => ({ saveDocument: vi.fn().mockResolvedValue({}) }));
vi.mock('../pptx-motion', () => ({ applyPptxMotion: vi.fn((blob) => blob), DEFAULT_MOTION_LEVEL: 'none' }));

const story = '一位旅人📷走过雨后的长街，看到旧屋的窗灯依然亮着。'.repeat(180) + '正文终点🧭';
const title = '雨后的长街和窗灯📷'.repeat(30) + '标题终点';
function photo(long = true): Photo {
  return { id: 'p1', projectId: 'proj', order: 0, fileName: 'sample.jpg', mimeType: 'image/jpeg',
    fileSize: 1, width: 2400, height: 1600, status: 'success', selected: true, isEdited: false,
    createdAt: 0, updatedAt: 0,
    analysis: { title: long ? title : '窗灯', story: long ? story : '小巷的灯亮着。',
      technique: { composition: '', lighting: '', color: '', lens: '', post: '' }, tags: [], mood: '', alt: '' },
  } as Photo;
}
const settings: ExportSettings = { ...DEFAULT_EXPORT_SETTINGS, includeOverview: false, includeTechnique: false,
  useCanvas: true, grid: { cols: 12, rows: 24, items: [
    { id: 'title', col: 0, row: 0, colSpan: 12, rowSpan: 2 },
    { id: 'image', col: 0, row: 2, colSpan: 8, rowSpan: 19 },
    { id: 'story', col: 8, row: 2, colSpan: 4, rowSpan: 19 },
  ] },
};

describe('文字容器边界', () => {
  it.each([0, -1, 0.1, 4])('不足一行（%s mm）不硬塞文字', (height) => {
    expect(fitText('不能消失📷', 30, height, makeFont('serif', 12, 14))).toMatchObject({ text: '', lines: 0, heightMm: 0, truncated: true });
  });
  it('码点截断不拆开代理对', () => {
    const fitted = fitText('📷'.repeat(100), 50, 10, makeFont('serif', 12, 14));
    expect(fitted.truncated).toBe(true);
    expect(fitted.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
    expect(fitted.text.replace(/📷|…/gu, '')).toBe('');
  });
  it('PPT 零高度返回空串，最小字号不下穿', () => {
    expect(fitPptBlock(title, 20, 3, 0)).toMatchObject({ text: '', height: 0, truncated: true });
    expect(fitPptBlock(title, 20.2, 3, 0.5, 8)).toMatchObject({ size: 8, truncated: true });
  });
  it('全文续页逐字保留且每页在高度内', () => {
    const font = bodyFontOption(settings.bodyFont).css;
    const chunks = splitPptText(story, 8.9, 5.6, 14, font);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toBe(normalizeText(story));
    chunks.forEach((chunk) => expect(measureHeightMm(chunk, 8.9 * 25.4, makeFont(font, 14, 14 * 1.35))).toBeLessThanOrEqual(5.6 * 25.4));
  });
});

type TextBox = { text: string; options: Record<string, unknown> };
let slides: TextBox[][];
class FakePptx {
  layout = ''; author = ''; title = '';
  addSlide() {
    const texts: TextBox[] = []; slides.push(texts);
    return { addText: (text: string, options: Record<string, unknown>) => texts.push({ text, options }), addImage: vi.fn(), addShape: vi.fn() };
  }
  async write() { return new Blob(['mock']); }
}

describe('PPT 所有版式长文回归（绘图调用，不生成 Office）', () => {
  beforeEach(() => { slides = []; vi.stubGlobal('window', { PptxGenJS: FakePptx }); });
  afterEach(() => vi.unstubAllGlobals());
  it.each(['split', 'stacked', 'full', 'book'] as const)('%s 不丢标题/正文，续页和审计一致', async (pptLayout) => {
    const result = await exportToPptx({ project: { name: '故事', id: 'proj' } as Project, photos: [photo()], settings: { ...settings, pptLayout } });
    expect(slides.length).toBeGreaterThan(2);
    expect(result.report?.pageCount).toBe(slides.length);
    const allText = slides.flat().map((box) => box.text).join('');
    expect(allText).toContain(title);
    const continuedText = slides.flat().filter((box) => box.options.fontSize === 14).map((box) => box.text).join('');
    expect(continuedText).toContain(story);
    expect(result.report?.pages.some((page) => page.note?.includes('全文续页'))).toBe(true);
    for (const box of slides.flat()) {
      const { x, y, w, h } = box.options as { x: number; y: number; w: number; h: number };
      expect(x).toBeGreaterThanOrEqual(0); expect(y).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(13.334); expect(y + h).toBeLessThanOrEqual(7.501);
    }
  });
  it('普通短文不多加续页', async () => {
    const result = await exportToPptx({ project: { name: '故事', id: 'proj' } as Project, photos: [photo(false)], settings: { ...settings, pptLayout: 'split' } });
    expect(slides).toHaveLength(2);
    expect(result.report?.pageCount).toBe(2);
  });
  it('超长书名完整放入续页，封面框不溢出', async () => {
    await exportToPptx({ project: { name: title, id: 'proj' } as Project, photos: [], settings });
    expect(slides.flat().map((box) => box.text).join('')).toContain(title);
    const coverTitle = slides[0][0];
    expect(Number(coverTitle.options.fontSize)).toBeLessThan(40);
    expect(Number(coverTitle.options.y) + Number(coverTitle.options.h)).toBeLessThan(7.5);
  });
});

describe('PDF 固定页最终保护', () => {
  const build = (p: Photo) => buildGridPhotoPage({ photo: p, index: 1, dataUrl: null, settings, contentCm: 16.6, contentHeightCm: 25.28 });
  it('普通图文保持成功导出', () => {
    expect(build(photo(false))).toContain('小巷的灯亮着。');
  });
  it('自动重排仍放不下的正文明确失败，而不是成功导出省略号', () => {
    const p = photo(); p.analysis!.title = '窗灯';
    expect(() => build(p)).toThrow(/PDF.*正文.*停止导出以免丢字/);
  });
  it('超长标题也不能静默截断', () => {
    const p = photo(); p.analysis!.story = '小巷的灯亮着。'; p.analysis!.title = title.repeat(6);
    expect(() => build(p)).toThrow(/标题.*停止导出以免丢字/);
  });
});
