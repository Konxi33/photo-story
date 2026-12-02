// src/lib/export/edition.ts
// 0.8.8：一份「书的版面」定义 —— 以前 PDF / Word / PPT 各有一套写死的版式，
// 用户在排版台上摆的只对 PDF 生效，导出成 Word/PPT 又是另一副样子（用户原话
// 「给 Word 和 PPT 也各做一个排版台，而不是全部都用同一个排版台」）。
//
// 所以：**每种导出格式各存一份版面**。
//   settings.editions.pdf / .word / .ppt
// 每份版面 = 版式气质 + 积木画布 + 封面 + 总览页。PDF 与 Word 用 A4 竖版网格
// （12×24），PPT 用 16:9 横版网格（16×9）—— 画幅不同，格子本身就该不同。
// 老项目没有 editions 字段，`resolveEdition()` 会从老设置推一份，升级后版面不变。

import type { ExportSettings } from '@/types/domain';
import { GRID_COLS, GRID_ROWS, applyLayout, getLayoutPreset, resolveLayout, type PageLayout } from './layout';

export type EditionFormat = 'pdf' | 'word' | 'ppt';

/** 版式气质：决定字号、留白、照片占比，而不是决定块放在哪 */
export type EditionId = 'photobook' | 'gallery' | 'zine' | 'archive' | 'contact';

export interface EditionPreset {
  id: EditionId;
  name: string;
  hint: string;
  marginCm: number;
  /** 正文相对字号（1 = 标准） */
  scale: number;
  /** 照片目标高度占版心的比例 */
  photoRatio: number;
  align: 'left' | 'center';
  folio: boolean;
  numbering: 'book' | 'none';
  /** 各格式对应的默认积木版式（见 LAYOUT_PRESETS / SLIDE_LAYOUTS） */
  layoutId: string;
}

export const EDITION_PRESETS: EditionPreset[] = [
  {
    id: 'photobook',
    name: '画册',
    hint: '整页大图 + 一段正文，最像正式摄影集',
    marginCm: 2.2,
    scale: 1,
    photoRatio: 0.7,
    align: 'left',
    folio: true,
    numbering: 'book',
    layoutId: 'photobook',
  },
  {
    id: 'gallery',
    name: '展览',
    hint: '图更大、字更少、满版留白，像展厅墙上的说明卡',
    marginCm: 2.8,
    scale: 0.94,
    photoRatio: 0.78,
    align: 'left',
    folio: false,
    numbering: 'none',
    layoutId: 'minimal',
  },
  {
    id: 'zine',
    name: '小志',
    hint: '紧凑一点、字小图小，页数省，适合自己印着玩',
    marginCm: 1.8,
    scale: 0.92,
    photoRatio: 0.6,
    align: 'left',
    folio: true,
    numbering: 'book',
    layoutId: 'journal',
  },
  {
    id: 'archive',
    name: '档案',
    hint: '参数与手法全印，给同行看的作品集',
    marginCm: 1.9,
    scale: 0.96,
    photoRatio: 0.58,
    align: 'left',
    folio: true,
    numbering: 'book',
    layoutId: 'tech',
  },
  {
    id: 'contact',
    name: '参赛',
    hint: '类别与评分都印，投稿与自评用',
    marginCm: 2,
    scale: 0.98,
    photoRatio: 0.62,
    align: 'left',
    folio: true,
    numbering: 'book',
    layoutId: 'contest',
  },
];

export function editionPreset(id: EditionId | undefined): EditionPreset {
  return EDITION_PRESETS.find((e) => e.id === id) ?? EDITION_PRESETS[0];
}

export interface CoverPlan {
  /** full = 满版照片 + 压深色条；framed = 照片放进版心、上下留白；text = 纯文字封面 */
  style: 'full' | 'framed' | 'text';
  titleAlign: 'left' | 'center';
  showMeta: boolean;
}

export interface OverviewPlan {
  columns: 2 | 3 | 4 | 5;
  crop: boolean;
  heading: 'index' | 'contents' | 'none';
}

export interface BookEdition {
  version: 1;
  edition: EditionId;
  layout: PageLayout;
  cover: CoverPlan;
  overview: OverviewPlan;
  marginCm: number;
  scale: number;
  photoRatio: number;
  align: 'left' | 'center';
  folio: boolean;
  numbering: 'book' | 'none';
}

export const DEFAULT_COVER: CoverPlan = { style: 'full', titleAlign: 'left', showMeta: true };
export const DEFAULT_OVERVIEW: OverviewPlan = { columns: 3, crop: true, heading: 'contents' };

/* ------------------------------ PPT 横版网格 ------------------------------ */

/** 16:9 画幅的积木网格（16 列 × 9 行） */
export const SLIDE_COLS = 16;
export const SLIDE_ROWS = 9;

/**
 * PPT 的三套横版版式。
 *
 * 幻灯片是横的，A4 网格（12×24）放上去块会被拉成细长条，所以 PPT 必须自己一套。
 * 这三套对应「讲解稿 / 满版放映 / 图文并排」三种真实放映场景。
 */
export const SLIDE_LAYOUTS: { id: string; name: string; hint: string; layout: PageLayout }[] = [
  {
    id: 'slide-talk',
    name: '讲解稿',
    hint: '图占左边一大块，右边一栏从上往下讲这张照片：标题、参数、故事、评分、手法、标签',
    layout: {
      cols: SLIDE_COLS,
      rows: SLIDE_ROWS,
      items: [
        { id: 'image', col: 0, row: 0, colSpan: 9, rowSpan: 9 },
        { id: 'title', col: 9, row: 0, colSpan: 7, rowSpan: 1 },
        { id: 'params', col: 9, row: 1, colSpan: 7, rowSpan: 1 },
        { id: 'story', col: 9, row: 2, colSpan: 7, rowSpan: 3 },
        { id: 'score', col: 9, row: 5, colSpan: 7, rowSpan: 1 },
        { id: 'technique', col: 9, row: 6, colSpan: 7, rowSpan: 2 },
        { id: 'tags', col: 9, row: 8, colSpan: 7, rowSpan: 1 },
      ],
    },
  },
  {
    id: 'slide-full',
    name: '满版放映',
    hint: '一整页都是照片，标题与参数压在底部一条 —— 放映时最像画册跨页',
    layout: {
      cols: SLIDE_COLS,
      rows: SLIDE_ROWS,
      items: [
        { id: 'image', col: 0, row: 0, colSpan: 16, rowSpan: 7 },
        { id: 'title', col: 0, row: 7, colSpan: 9, rowSpan: 1 },
        { id: 'params', col: 9, row: 7, colSpan: 7, rowSpan: 1 },
        { id: 'story', col: 0, row: 8, colSpan: 16, rowSpan: 1 },
      ],
    },
  },
  {
    id: 'slide-duo',
    name: '图文并排',
    hint: '左图右文各占一半，适合文字长、要在会上念出来的稿子',
    layout: {
      cols: SLIDE_COLS,
      rows: SLIDE_ROWS,
      items: [
        { id: 'image', col: 0, row: 0, colSpan: 8, rowSpan: 9 },
        { id: 'title', col: 8, row: 0, colSpan: 8, rowSpan: 1 },
        { id: 'params', col: 8, row: 1, colSpan: 8, rowSpan: 1 },
        { id: 'story', col: 8, row: 2, colSpan: 8, rowSpan: 3 },
        { id: 'technique', col: 8, row: 5, colSpan: 8, rowSpan: 2 },
        { id: 'score', col: 8, row: 7, colSpan: 8, rowSpan: 1 },
        { id: 'tags', col: 8, row: 8, colSpan: 8, rowSpan: 1 },
      ],
    },
  },
];

export function slideLayoutPreset(id: string | undefined): PageLayout {
  const found = SLIDE_LAYOUTS.find((s) => s.id === id);
  return found ? found.layout : SLIDE_LAYOUTS[0].layout;
}

function presetLayout(id: EditionId, format: EditionFormat): PageLayout {
  if (format === 'ppt') {
    const map: Partial<Record<EditionId, string>> = {
      photobook: 'slide-full',
      gallery: 'slide-full',
      zine: 'slide-duo',
      archive: 'slide-talk',
      contact: 'slide-talk',
    };
    return slideLayoutPreset(map[id]);
  }
  const preset = getLayoutPreset(editionPreset(id).layoutId) ?? getLayoutPreset('photobook');
  return preset ? preset.layout : resolveLayout({} as ExportSettings);
}

const PORTRAIT_FORMATS: EditionFormat[] = ['pdf', 'word'];

/** 老项目：有 grid 就用 grid，没有就按气质挑一套版式 */
export function resolveEdition(settings: ExportSettings | undefined, format: EditionFormat = 'pdf'): BookEdition {
  const s = settings ?? ({} as ExportSettings);
  const saved = s.editions?.[format] ?? (format === 'word' ? s.editions?.pdf : undefined);
  if (saved && saved.version === 1) {
    const preset = editionPreset(saved.edition);
    return {
      ...saved,
      layout: saved.layout?.items?.length ? saved.layout : presetLayout(saved.edition, format),
      marginCm: Number(saved.marginCm) || preset.marginCm,
      scale: Number(saved.scale) || preset.scale,
      photoRatio: Number(saved.photoRatio) || preset.photoRatio,
    };
  }

  const guess = guessEdition(s);
  const preset = editionPreset(guess);
  const hasGrid = Boolean(s.grid && Array.isArray(s.grid.items) && s.grid.items.length > 0);
  const layout =
    hasGrid && PORTRAIT_FORMATS.includes(format) ? resolveLayout(s) : presetLayout(preset.id, format);
  return {
    version: 1,
    edition: preset.id,
    layout,
    cover: DEFAULT_COVER,
    overview: { ...DEFAULT_OVERVIEW, columns: (s.overviewColumns === 2 ? 2 : 3) as OverviewPlan['columns'] },
    marginCm: format === 'ppt' ? 0.9 : preset.marginCm,
    scale: preset.scale,
    photoRatio: preset.photoRatio,
    align: preset.align,
    folio: preset.folio,
    numbering: preset.numbering,
  };
}

/** 没存过 edition 的老项目：从已有设置里猜一个最接近的气质 */
function guessEdition(settings: ExportSettings): EditionId {
  if (settings.pageStyle === 'archive') return 'archive';
  if (settings.pageStyle === 'essay') return 'zine';
  if (settings.templateId === 'contest') return 'contact';
  return 'photobook';
}

/** 换气质：连带换掉那套默认格子（用户已经自己摆过的话不覆盖） */
export function applyEditionPreset(current: BookEdition, id: EditionId, keepLayout: boolean, format: EditionFormat): BookEdition {
  const preset = editionPreset(id);
  return {
    ...current,
    edition: id,
    layout: keepLayout ? current.layout : presetLayout(id, format),
    marginCm: format === 'ppt' ? current.marginCm : preset.marginCm,
    scale: preset.scale,
    photoRatio: preset.photoRatio,
    align: preset.align,
    folio: preset.folio,
    numbering: preset.numbering,
  };
}

/** 把某一种格式的版面写回 ExportSettings */
export function applyEdition(settings: ExportSettings, format: EditionFormat, edition: BookEdition): ExportSettings {
  const next: ExportSettings = {
    ...settings,
    editions: { ...(settings.editions ?? {}), [format]: edition },
  };
  // 只有 PDF 写回 grid/useCanvas —— 老代码（PDF 与预览）只认 settings.grid，
  // 而 Word / PPT 各有自己的 editions 条目，不能互相顶掉。
  if (format !== 'pdf') return next;
  return applyLayout(next, edition.layout);
}

/**
 * 导出前把「这一种格式的版面」灌进 settings。
 *
 * 三个导出器（PDF/Word/PPT）都只认 `settings.grid` 与 `useCanvas`，所以只要在进门
 * 处换成该格式自己的格子，它们立刻都会按「自己的排版台」排 —— 不用改渲染逻辑。
 *
 * 没存过版面的格式保持原行为（PDF 用摄影书排版、Word 用单栏流式、PPT 用讲解稿）。
 * 这样老项目升级后打开还是原来那份书，用户在排版台里按过保存才变成自定义版面。
 */
export function withEdition(settings: ExportSettings, format: EditionFormat): ExportSettings {
  const own = settings.editions?.[format];
  // Word 没单独存过时跟 PDF 的那份（用户通常先调好 PDF，再让 Word 长成一样）
  const fallback = format === 'word' ? settings.editions?.pdf : undefined;
  const saved = own ?? fallback;

  if (format === 'ppt') {
    const edition = resolveEdition(settings, 'ppt');
    return {
      ...settings,
      useGrid: true,
      useCanvas: true,
      grid: { cols: edition.layout.cols, rows: edition.layout.rows, items: edition.layout.items },
      blocks: edition.layout.items.map((i) => i.id),
    };
  }

  if (!saved) return settings;
  return applyLayout(settings, saved.layout);
}

export function normalizeBookEdition(value: unknown, format: EditionFormat = 'pdf'): BookEdition | undefined {  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Partial<BookEdition>;
  if (raw.version !== 1) return undefined;
  const preset = editionPreset(raw.edition);
  return {
    version: 1,
    edition: preset.id,
    layout:
      raw.layout && Array.isArray(raw.layout.items) && raw.layout.items.length
        ? raw.layout
        : presetLayout(preset.id, format),
    cover: { ...DEFAULT_COVER, ...(raw.cover ?? {}) },
    overview: { ...DEFAULT_OVERVIEW, ...(raw.overview ?? {}) },
    marginCm: Number(raw.marginCm) || preset.marginCm,
    scale: Number(raw.scale) || preset.scale,
    photoRatio: Number(raw.photoRatio) || preset.photoRatio,
    align: raw.align === 'center' ? 'center' : 'left',
    folio: raw.folio !== false,
    numbering: raw.numbering === 'none' ? 'none' : 'book',
  };
}

/**
 * 版心尺寸（cm）：PPT 横版按画幅算，纸张按实际开本与装订线算。
 * 0.9.0：以前无论选什么纸都按 A4 的 21×29.7 算，纸型换成 A5 时版心比纸还宽；
 * 现在纸张尺寸跟着 paperSize 走（不传则仍是 A4，老调用点行为不变）。
 */
export function editionContentCm(
  edition: BookEdition,
  format: EditionFormat,
  paperSize: 'a4' | 'a5' = 'a4',
): { w: number; h: number } {
  if (format === 'ppt') {
    const w = (13.333 - edition.marginCm / 2.54 * 2) * 2.54;
    const h = (7.5 - edition.marginCm / 2.54 * 2) * 2.54;
    return { w, h };
  }
  const [paperW, paperH] = paperSize === 'a5' ? [14.8, 21] : [21, 29.7];
  const w = paperW - edition.marginCm * 2;
  const h = paperH - edition.marginCm * 2;
  return { w, h };
}

export { GRID_COLS, GRID_ROWS };
