// src/lib/export/word-grid.ts
'use client';

/**
 * 0.6.0：把「一页 = 一张 12×24 的积木画布」画进 Word。
 *
 * 做法：整页就是一张**无边框、固定布局**的表格。
 *   - 每个积木占若干个单元格（colSpan/rowSpan），行高按 EXACT 精确给定；
 *   - docx 的 TableCell 支持 rowSpan/columnSpan，库会自动补
 *     `<w:vMerge w:val="continue"/>`（已实测：LibreOffice 渲染正确）；
 *   - 一行只在「从这里开始」的积木位置上给单元格，被上面跨下来的位置不传，
 *     库会按列位置自动插入续接格。
 *
 * 为什么要表格：Word 里没有绝对定位，段落流表达不了「图在左、文字在右、
 * 下面横过来一段」。去掉边框后，读者看不出表格存在。
 */

import {
  AlignmentType,
  BorderStyle,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  HeightRule,
  TableLayoutType,
  VerticalAlign,
  VerticalMergeType,
  WidthType,
  type ITableCellOptions,
  LineRuleType,
  PageBreak,
} from 'docx';

import { WORD_COLORS, WORD_FONTS, toDocxColor } from '@/config/wordLayout';
import type { ExportSettings, Photo, PhotoAnalysis, Technique } from '@/types/domain';

import { type BlockContext, buildPhotoSection, renderBlock } from './body';
import { type CanvasCell, planCanvasPage } from './canvas';
import { lineHeightMm, makeFont, measureLines, normalizeText } from './text-measure';
import { blockHasContent } from './bands';
import { recordWordPage } from './audit';
import { type PhotoBlockId, resolveBlocks } from './blocks';
import { layoutOrder } from './layout';
import { buildRunStyle } from './fonts';
import { renderFlatBlock } from './flat-blocks';
import { spacerParagraph } from './paragraphs';
import { bodyFontOption, headFontOption } from './bookStyle';
import { figureNumber, pageStyle, tidyReading, type TypeSpec } from './typography';

// 说明：网格页不需要显式分页（见 buildGridPhotoSection 里的注释），
// 所以这里不引 pageBreakParagraph。
import { type EncodedImage } from './image-encode';
import {
  measureTextCm,
  planLayoutPage,
  resolveLayout,
  type ItemPlan,
  type PageLayout,
} from './layout';

export interface GridSectionParams {
  photo: Photo;
  index: number;
  image: EncodedImage | null;
  settings: ExportSettings;
  /** 版心宽度（cm） */
  contentCm: number;
  /** 版心高度（cm） */
  contentHeightCm: number;
  /** 这一页要不要另起一页 */
  pageBreakBefore?: boolean;
  /** 页头（紧凑章头之类），画在积木表格上面 */
  heading?: (Paragraph | Table)[];
}

/** 单元格内边距 0，积木才能贴住格线 */
const CELL_MARGINS = { top: 0, bottom: 0, left: 0, right: 0 };

const NO_BORDERS = {
  top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
};

/**
 * 0.8.9：两栏之间的呼吸。
 * 原来左右各留 120 twips（0.21cm），两栏正文几乎贴在一起，缩略看像右边那栏「压」在正文上；
 * 现在合计 0.53cm，跟 PDF 里两栏的栏间距对齐。
 */
const COLUMN_GAP_TWIPS = 300;

/* ----------------------------- 文字裁剪 ----------------------------- */

/** 把文字裁到指定高度内（末尾补省略号）：格子是固定的，宁可少印几个字也不溢出 */
function fitText(text: string, widthCm: number, maxCm: number, pt: number, lineRatio = 1.6): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || maxCm <= 0) return '';
  if (measureTextCm(clean, widthCm, pt, lineRatio).needCm <= maxCm) return clean;

  let length = clean.length;
  while (length > 6) {
    length = Math.floor(length * 0.9);
    const cut = clean.slice(0, length).trimEnd() + '…';
    if (measureTextCm(cut, widthCm, pt, lineRatio).needCm <= maxCm) return cut;
  }
  return clean.slice(0, 6) + '…';
}

const TECHNIQUE_KEYS: (keyof Technique)[] = ['composition', 'lighting', 'color', 'lens', 'post'];

/** 拍摄手法 5 条：从后往前丢，直到高度够 */
function fitTechnique(
  technique: Technique,
  widthCm: number,
  maxCm: number,
  pt: number,
): Technique | undefined {
  const present = TECHNIQUE_KEYS.filter((key) => String(technique[key] ?? '').trim().length > 0);
  for (let keep = present.length; keep > 0; keep -= 1) {
    const allowed = present.slice(0, keep);
    const text = allowed.map((key) => String(technique[key]).trim()).join(' ');
    const need = Math.max(keep * pt * 0.03528 * 1.6, measureTextCm(text, widthCm, pt, 1.55).needCm);
    if (need + 0.35 <= maxCm) {
      const next: Technique = { composition: '', lighting: '', color: '', lens: '', post: '' };
      allowed.forEach((key) => {
        next[key] = String(technique[key]);
      });
      return next;
    }
  }
  return undefined;
}

/** 三块建议按高度裁剪 */
function fitGroup(items: string[] | undefined, widthCm: number, maxCm: number, pt: number): string[] {
  if (!items || items.length === 0) return [];
  const kept: string[] = [];
  let used = 0;
  for (const item of items) {
    const need = measureTextCm(item, widthCm, pt, 1.5).needCm + 0.12;
    if (used + need > maxCm && kept.length > 0) break;
    kept.push(item);
    used += need;
  }
  return kept;
}

/** 按格子尺寸裁剪要印的内容（只处理文字类积木；图片自己 contain） */
function trimAnalysis(
  analysis: PhotoAnalysis | undefined,
  id: string,
  widthCm: number,
  heightCm: number,
): PhotoAnalysis | undefined {
  if (!analysis) return undefined;
  switch (id) {
    case 'story':
      return { ...analysis, story: fitText(analysis.story ?? '', widthCm, heightCm - 0.45, 10.5, 1.65) };
    case 'alt':
      return { ...analysis, alt: fitText(analysis.alt ?? '', widthCm, heightCm - 0.12, 9, 1.5) };
    case 'technique':
      return {
        ...analysis,
        technique: fitTechnique(analysis.technique, widthCm, heightCm - 0.12, 9.5) ?? {
          composition: '',
          lighting: '',
          color: '',
          lens: '',
          post: '',
        },
      };
    case 'advice':
      return {
        ...analysis,
        whyGood: fitGroup(analysis.whyGood, widthCm, heightCm - 0.35, 9),
        improve: fitGroup(analysis.improve, widthCm, heightCm - 0.35, 9),
        imitate: fitGroup(analysis.imitate, widthCm, heightCm - 0.35, 9),
      };
    default:
      return analysis;
  }
}

/* --------------------------- 单元格内容 --------------------------- */

/**
 * 窄格子里的评分卡。
 * 原来的评分卡是 4 列固定宽度的表格，塞进 5~6cm 的格子会把「82.4」拆成
 * 竖排一个字一行；这里改成两行的紧凑写法，小格子里反而更清楚。
 */
function compactScore(
  score: NonNullable<PhotoAnalysis['score']>,
  widthCm: number,
): Paragraph[] {
  const b = score.breakdown;
  const dims: [string, number][] = [
    ['构图', b.composition],
    ['光线', b.lighting],
    ['调色', b.color],
    ['主体', b.subject],
    ['时机', b.timing],
    ['技术', b.technique],
  ];
  const perLine = widthCm >= 7 ? 3 : 2;
  const lines: string[] = [];
  for (let i = 0; i < dims.length; i += perLine) {
    lines.push(
      dims
        .slice(i, i + perLine)
        .map(([label, value]) => `${label} ${Number(value).toFixed(0)}`)
        .join(' · '),
    );
  }

  const out: Paragraph[] = [
    new Paragraph({
      alignment: AlignmentType.LEFT,
      spacing: { before: 0, after: 60, line: 300 },
      children: [
        new TextRun({
          ...buildRunStyle(WORD_FONTS.storyBody, { color: toDocxColor(WORD_COLORS.nearBlack) }),
          text: `总分 ${score.overall.toFixed(1)}`,
          bold: true,
        }),
        new TextRun({
          ...buildRunStyle(WORD_FONTS.caption, { color: toDocxColor(WORD_COLORS.lightGray) }),
          text: `  /100`,
        }),
      ],
    }),
  ];

  for (const line of lines) {
    out.push(
      new Paragraph({
        spacing: { before: 0, after: 0, line: 240 },
        children: [
          new TextRun({
            ...buildRunStyle(WORD_FONTS.caption, { color: toDocxColor(WORD_COLORS.midGray) }),
            text: line,
          }),
        ],
      }),
    );
  }
  return out;
}

function cellContent(plan: ItemPlan, params: GridSectionParams): (Paragraph | Table)[] {
  const { photo, image, settings } = params;
  const id = plan.item.id;
  const analysis = photo.status === 'success' ? photo.analysis : undefined;
  // 收字时只给格子的 90% 高度：Word 的行距（1.2×）和段前后距会把实际占高撑大，
  // 按满格量出来的段落落进格子时，最后一行常被行高裁掉半个字（用户：「裁掉的被裁掉了」）。
  // 留一成余量，宁可早一句收住，也不让字被切在格子里。
  const trimmed = trimAnalysis(analysis, id, plan.widthCm, plan.heightCm * 0.9);

  // 窄格子里的评分卡改用紧凑写法（表格版会把「82.4」拆成竖排）
  if (id === 'score' && plan.widthCm < 9 && analysis?.score) {
    return compactScore(analysis.score, plan.widthCm);
  }

  // 内容是否出现由画布决定，所以这里放开旧的布尔开关 ——
  // 否则「关掉 includeTechnique」的用户在画布上加回拍摄手法会被静默吞掉。
  const openSettings: ExportSettings = {
    ...settings,
    includeStory: true,
    includeTechnique: true,
    includeTags: true,
    includeMood: true,
    includeAlt: true,
    captionUnderImage: true,
  };

  const ctx: BlockContext = {
    photo,
    index: params.index,
    image,
    settings: openSettings,
    analysis: trimmed,
    contentCm: plan.widthCm,
    imageRoomCm: plan.heightCm,
    imageFrame: { widthCm: plan.widthCm, heightCm: plan.heightCm },
    sticky: false,
  };

  // 0.6.3：评分/建议/参数一律压成段落，格子内不再嵌表（Word 里嵌套表会把行高算错）
  const flat = renderFlatBlock({
    id,
    analysis: trimmed,
    widthCm: plan.widthCm,
    index: params.index,
  });
  if (flat && flat.length > 0) return flat;

  const out = renderBlock(id, ctx, {}, true);
  if (out.length === 0) {
    return [new Paragraph({ spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' }, children: [] })];
  }
  return out;
}

/* ------------------------------ 主体 ------------------------------ */

interface Occupied {
  [key: string]: true;
}

/**
 * 一页照片（积木版）。返回段落/表格序列，调用方直接塞进 section children。
 */
export function buildGridPhotoSection(params: GridSectionParams): (Paragraph | Table)[] {
  const { photo, index, settings, contentCm, contentHeightCm, heading, pageBreakBefore } = params;
  const layout: PageLayout = resolveLayout(settings);
  const plan = planLayoutPage({ photo, index, settings, contentCm, contentHeightCm });

  const out: (Paragraph | Table)[] = [];
  // 0.6.1：高度预算要把「同一页顶上的紧凑章头」和「表后那一小段空隙」都算进去。
  // 关键教训：LibreOffice / Word 里 `HeightRule.EXACT` **不会裁掉超出的内容**，
  // 单元格里的嵌套小表（拍摄参数、评分卡）一旦比格子高，整行就会长高，
  // 表格因此比页面高一点点 —— 最后那一行被挤到下一页，看起来就是一张白纸。
  // 所以宁可多留 2.6cm：少印两行字，也不能让每张照片后面跟一张白页。
  const headingCm = heading && heading.length > 0 ? 3.4 : 0;
  const heightCm = Math.max(6, contentHeightCm - 2.6 - headingCm);

  // 0.6.0 起不再插分页段落：网格页永远是 24 行、占满版心，下一张表自然顶到
  // 新的一页去。之前用「段落 + 分页符」，表格前后夹一个分页段落时
  // LibreOffice 会在每章之间多印一张空白页（实测 22 页渲成 39 页）。
  void pageBreakBefore;

  if (heading && heading.length > 0) out.push(...heading);

  const colTwips = Math.floor((contentCm * 567) / layout.cols);
  const rowTwips = Math.floor((heightCm * 567) / layout.rows);

  const byRow = new Map<number, ItemPlan[]>();
  for (const itemPlan of plan.items) {
    const row = itemPlan.item.row;
    const list = byRow.get(row) ?? [];
    list.push(itemPlan);
    byRow.set(row, list);
  }
  byRow.forEach((list) => list.sort((a, b) => a.item.col - b.item.col));

  const occupied: Occupied = {};
  const rows: TableRow[] = [];

  for (let row = 0; row < layout.rows; row += 1) {
    const cells: TableCell[] = [];
    const starting = byRow.get(row) ?? [];

    for (const itemPlan of starting) {
      const { col, colSpan, rowSpan } = itemPlan.item;
      const options: ITableCellOptions = {
        width: { size: colTwips * colSpan, type: WidthType.DXA },
        columnSpan: colSpan > 1 ? colSpan : undefined,
        rowSpan: rowSpan > 1 ? rowSpan : undefined,
        // 图片在格子里上下居中：竖长的格子里 3:2 的图上下留白均分，像装裱过的照片
        verticalAlign: itemPlan.item.id === 'image' ? VerticalAlign.CENTER : VerticalAlign.TOP,
        margins: CELL_MARGINS,
        children: cellContent(itemPlan, params),
      };
      cells.push(new TableCell(options));
      for (let r = row; r < Math.min(layout.rows, row + rowSpan); r += 1) {
        for (let c = col; c < Math.min(layout.cols, col + colSpan); c += 1) {
          occupied[`${r}:${c}`] = true;
        }
      }
    }

    // 兜底：没被任何积木覆盖的格子补空格子，保证每行单元格总数等于列数。
    let filler = 0;
    for (let col = 0; col < layout.cols; col += 1) {
      if (occupied[`${row}:${col}`]) continue;
      // 只有「本行没有积木从这里开始」时才补，跨行占用的列不补
      const coveredFromAbove = plan.items.some((itemPlan) => {
        const item = itemPlan.item;
        return item.col === col && item.row < row && item.row + item.rowSpan > row;
      });
      if (coveredFromAbove) {
        filler += 1;
        continue;
      }
      cells.push(
        new TableCell({
          width: { size: colTwips, type: WidthType.DXA },
          verticalAlign: VerticalAlign.TOP,
          margins: CELL_MARGINS,
          children: [new Paragraph({ spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' }, children: [] })],
        }),
      );
    }
    void filler;

    rows.push(
      new TableRow({
        height: { value: rowTwips, rule: HeightRule.EXACT },
        cantSplit: true,
        children: cells,
      }),
    );
  }

  out.push(
    new Table({
      layout: TableLayoutType.FIXED,
      width: { size: Math.round(contentCm * 567), type: WidthType.DXA },
      borders: NO_BORDERS,
      rows,
    }),
  );

  return out;
}

/**
 * 没有网格设置时（老项目），走 0.5.7 的板块竖排。
 * document.ts 用它做兼容，避免两套逻辑分叉。
 */
export { buildPhotoSection };

/**
 * 0.6.3：Word 的「两栏流式」页。
 *
 * 为什么另起一条路：12×24 精确网格在 Chromium（PDF）里表现很好，但 Word 的表格
 * 行高有个脾气 —— HeightRule.EXACT 只影响行的「名义高度」，单元格里的文字或嵌套
 * 小表一高，整行照样长高，于是下一行的内容被推下去，视觉上就是「图片和表格跑位、
 * 字压在图片上」。
 *
 * 两栏流式没有这个问题：左栏（序号/标题/大图/图注/正文）与右栏（评分/建议/手法/
 * 参数/相机/类别/标签/氛围/无障碍）各是一个单元格，内容在里面自然往下排，
 * 谁高就谁高，绝不会互相压住，也不会跑出纸面。
 */
export interface FlowSectionParams {
  photo: Photo;
  index: number;
  image: EncodedImage | null;
  settings: ExportSettings;
  /** 版心宽（cm） */
  contentCm: number;
  /** 紧凑章头的段落：要和这一页的第一张同页 */
  heading?: (Paragraph | Table)[];
  /** 这一页是否另起一页 */
  pageBreakBefore?: boolean;
}

const FLOW_LEFT: PhotoBlockId[] = ['index', 'title', 'image', 'caption', 'story'];
const FLOW_RIGHT: PhotoBlockId[] = [
  'score',
  'advice',
  'technique',
  'params',
  'exif',
  'category',
  'tags',
  'mood',
  'alt',
];

export function buildFlowPhotoSection(params: FlowSectionParams): (Paragraph | Table)[] {
  const { photo, index, image, settings, contentCm } = params;
  const ids = resolveBlocks(settings);
  if (!ids.includes('image')) return [];

  const leftIds = FLOW_LEFT.filter((id) => ids.includes(id));
  const rightIds = FLOW_RIGHT.filter((id) => ids.includes(id));

  // 左右 8:4 —— 画册里最耐看的分栏，右栏只放「小字信息」

  const totalTwips = Math.round(contentCm * 567);
  const leftTwips = Math.round(totalTwips * 0.665);
  const rightTwips = totalTwips - leftTwips;
  const leftCm = (leftTwips / 567) * 0.96;
  const rightCm = (rightTwips / 567) * 0.96;

  // 板块清单本身决定印不印，旧布尔开关一律视为打开，
  // 免得出现「用户把某块拖上纸、但内容被开关吞掉」。
  const openSettings: ExportSettings = {
    ...settings,
    includeStory: true,
    includeTechnique: true,
    includeTags: true,
    includeMood: true,
    includeAlt: true,
    includeScoreDetail: true,
    captionUnderImage: true,
  };

  const mkCtx = (widthCm: number, imageRowsCm: number): BlockContext => ({
    photo,
    index,
    image,
    settings: openSettings,
    analysis: photo.status === 'success' ? photo.analysis : undefined,
    contentCm: widthCm,
    imageRoomCm: imageRowsCm,
    imageFrame: { widthCm, heightCm: imageRowsCm },
    sticky: false,
  });

  const render = (
    list: PhotoBlockId[],
    widthCm: number,
    imageRowsCm: number,
    lead: boolean,
  ): (Paragraph | Table)[] => {
    const ctx = mkCtx(widthCm, imageRowsCm);
    const out: (Paragraph | Table)[] = [];
    list.forEach((id, i) => {
      const isFirst = i === 0;
      const isTail = i === list.length - 1;
      const flat = renderFlatBlock({ id, analysis: ctx.analysis, widthCm, index });
      if (flat && flat.length > 0) {
        out.push(...flat);
        return;
      }
      out.push(...renderBlock(id, ctx, { pageBreakBefore: lead && isFirst }, isTail && !lead));
    });
    return out;
  };

  // 图框高度按「版心高 - 下方文字」估算：留 11cm 给正文和图注
  const imageHeightCm = Math.max(7, Math.min(13, 25.2 - 11.5));

  const leftCell = new TableCell({
    width: { size: leftTwips, type: WidthType.DXA },
    margins: { top: 0, bottom: 0, left: 0, right: 220 },
    children: render(leftIds, leftCm, imageHeightCm, Boolean(params.pageBreakBefore)),
  });
  const rightCell = new TableCell({
    width: { size: rightTwips, type: WidthType.DXA },
    margins: { top: 0, bottom: 0, left: 200, right: 0 },
    children:
      rightIds.length > 0
        ? render(rightIds, rightCm, imageHeightCm, false)
        : [new Paragraph({ text: '' })],
  });

  const table = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    borders: NO_BORDERS,
    rows: [new TableRow({ cantSplit: true, children: [leftCell, rightCell] })],
  });

  const out: (Paragraph | Table)[] = [];
  if (params.heading && params.heading.length > 0) out.push(...params.heading);
  out.push(table);
  return out;
}

export const NARROW_TEXT_INSET_CM = 0.55;
export const PAGE_TAIL_RESERVE_CM = 0.8;
/** 竖构图并排页右栏真正能写的宽度：栏宽减掉内边距 */
export const narrowTextWidthCm = (columnCm: number): number => columnCm - NARROW_TEXT_INSET_CM;

const IMAGE_MIN_CM = 4.6;
const IMAGE_MAX_CM = 18;

/**
 * 一页里照片到底能占多高。
 *
 * 为什么单独抽出来：这段算式原来在「初算」和「让位后重算」两处各写一遍，
 * 改一处漏一处，估算的图高就和实际排出来的不一致 —— 表现为 Word 多排一行、
 * 多出一整页只有两行字的空白页（0.9.1 实测 26 页里有 4 页是这样来的）。
 *
 * 为什么还要按宽度再取一次 min：高度预算是「文字之后剩下的」，但横构图照片的
 * 宽度会先顶到版心宽（3:2 的图吃满 16.6cm 只有 11.07cm 高），多给的高度它用不上。
 * 这是纸宽与画幅比决定的物理上限，不是排版没排满 —— 富余只能分给上下呼吸。
 */
export function imageBudgetCm(input: {
  contentHeightCm: number;
  contentCm: number;
  headingCm: number;
  textHeightCm: number;
  aspect: number;
  reserveCm?: number;
}): { frameCm: number; fillCm: number } {
  const reserve = input.reserveCm ?? PAGE_TAIL_RESERVE_CM;
  const frameCm = Math.max(
    IMAGE_MIN_CM,
    Math.min(IMAGE_MAX_CM, input.contentHeightCm - input.headingCm - input.textHeightCm - reserve),
  );
  const fillCm = Math.min(frameCm, input.contentCm / Math.max(0.2, input.aspect));
  return { frameCm, fillCm };
}

export interface CanvasBandsParams {
  photo: Photo;
  index: number;
  image: EncodedImage | null;
  settings: ExportSettings;
  /** 版心宽（cm） */
  contentCm: number;
  /** 版心高（cm） */
  contentHeightCm: number;
  /** 紧凑章头的段落：要和这一页的第一张同页 */
  heading?: (Paragraph | Table)[];
  /** 这一页是否另起一页 */
  pageBreakBefore?: boolean;
}

/**
 * 0.8.7：Word 照排版台排 —— 「通栏块 + 两栏区」的混合结构。
 *
 * 历史教训（都踩过）：
 *   · 把画布原样翻译成 docx 表格（vMerge + rowSpan + HeightRule.EXACT）→ Word 里
 *     整页塌掉：标题消失、正文被截成「雨停之后，车…」。docx 的行高不裁内容，
 *     跨行合并也不会像浏览器那样撑开。
 *   · 按画布「一行一条表带、共 12 列」→ 第 18/19 行只有右栏有块，左栏留两行空白
 *     （用户看到的「参数和拍摄手法之间空一大块」）；而且每行独立估高再相加，
 *     比真实排版高 30% 以上，「类别」被挤到下一页 —— 一张白纸上只有一行「类别：雨夜」。
 *
 * 现在：
 *   · 占满整幅的块（标题、大图、类别）→ 通栏，挨着往下排；
 *   · 其余连续的窄块 → 合并成**一个两栏区**：按中轴线分左右，左栏一块、右栏一块，
 *     栏高取两边较高者。这样既保留「正文在左、评分/标签在右」的画布观感，
 *     又不会为空行付白纸，也不会把高度估虚高。
 *   · 高度一律不写死，全部交给 Word 自然撑开 —— 字永远不会被裁、被压。
 */
export function buildCanvasBandsSection(params: CanvasBandsParams): (Paragraph | Table)[] {
  const { photo, index, image, settings, contentCm, contentHeightCm } = params;
  const ids = resolveBlocks(settings);
  const items = (settings.grid?.items ?? [])
    .filter((item) => ids.includes(item.id))
    .sort((a, b) => a.row - b.row || a.col - b.col);
  if (!items.some((item) => item.id === 'image')) return [];

  const cols = Math.max(1, settings.grid?.cols ?? 12);
  const unitCm = contentCm / cols;

  interface Cell {
    id: PhotoBlockId;
    col: number;
    span: number;
    row: number;
    rowSpan: number;
  }
  const cells: Cell[] = items.map((item) => {
    const col = Math.max(0, Math.min(cols - 1, item.col ?? 0));
    return {
      id: item.id,
      col,
      span: Math.max(1, Math.min(cols - col, item.colSpan ?? 1)),
      row: Math.max(0, item.row ?? 0),
      rowSpan: Math.max(1, item.rowSpan ?? 1),
    };
  });
  // 通栏 = 几乎占满整幅（12 列里 11 列也算）。8/12 的「正文」不是通栏，
  // 它是左栏里的一块，要和右边的评分/标签并排。
  const WIDE_MIN = cols - 1;

  interface Region {
    left: Cell[];
    right: Cell[];
    leftSpan: number;
  }
  type Block = { wide: Cell } | { region: Region };
  const blocks: Block[] = [];
  let run: Cell[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    const left: Cell[] = [];
    const right: Cell[] = [];
    for (const cell of run) {
      if (cell.col + cell.span / 2 <= cols / 2) left.push(cell);
      else right.push(cell);
    }
    // 1.0.0.1：类别只有一行，本质是元数据 —— 放到右栏最上面（紧贴图片下沿），
    // 既不会吊在整页最后变成孤行，也不改变整段的高度（同一个格，只换了先后）。
    const catAt = right.findIndex((c) => c.id === 'category');
    if (catAt > 0) {
      const [cat] = right.splice(catAt, 1);
      right.unshift(cat);
    }
    const spanFromCards = Math.max(...left.map((c) => c.col + c.span), 0);
    const leftSpan = Math.min(cols - 1, Math.max(Math.ceil(cols * 0.5), spanFromCards));
    blocks.push({ region: { left, right, leftSpan } });
    run = [];
  };

  // 0.8.8：同一张照片的窄块并成「一个版」——左栏正文/参数/手法，
  // 右栏评分/标签/氛围/无障碍，两列各自连续往下走。
  // 之前按画布行切成好几段，左右两边高度不等，段与段之间就留出空洞
  // （右栏标签后面空一大片）。一个版只有一次「取高」，多余留白在页底。
  for (const cell of cells) {
    if (cell.span >= WIDE_MIN) {
      flush();
      blocks.push({ wide: cell });
    } else {
      run.push(cell);
    }
  }
  flush();

  // 只有一边有块的段（比如画布右侧只有标签+氛围）并入相邻的对面段，
  // 免得出现「左栏空白、右栏一小撮」的孤段。
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (!('region' in block)) continue;
    const onlyLeft = block.region.left.length > 0 && block.region.right.length === 0;
    const onlyRight = block.region.right.length > 0 && block.region.left.length === 0;
    if (!onlyLeft && !onlyRight) continue;
    const prev = blocks[i - 1];
    const next = blocks[i + 1];
    const canPrev =
      prev && 'region' in prev && onlyLeft ? prev.region.right.length > 0 : prev && 'region' in prev && onlyRight ? prev.region.left.length > 0 : false;
    const canNext =
      next && 'region' in next && onlyLeft ? next.region.right.length > 0 : next && 'region' in next && onlyRight ? next.region.left.length > 0 : false;
    if (canPrev && prev && 'region' in prev) {
      prev.region.left = [...prev.region.left, ...block.region.left];
      prev.region.right = [...prev.region.right, ...block.region.right];
      blocks.splice(i, 1);
      i -= 1;
      continue;
    }
    if (canNext && next && 'region' in next) {
      next.region.left = [...block.region.left, ...next.region.left];
      next.region.right = [...block.region.right, ...next.region.right];
      blocks.splice(i, 1);
      i -= 1;
    }
  }

  // 1.0.0.1：「类别：xxx」在用户画布里几乎是通栏（12 列里的 11–12 列），
  // 按顺序渲染就永远是整页的最后一个块 —— 正文与图片都在上面，
  // 它孤零零掉在左栏页底（用户实测截图里就是那一行，与右栏底之间空一块）。
  // 它只有一行字、本质是照片元数据，应该跟着图走：并进紧邻上一个两栏段的右栏末尾，
  // 接在「无障碍」后面随正文一起流动；万一右栏排不下，它会自然流到下一页顶部、
  // 落在下一张图上方，而不是被硬压在某页页尾。独占一页的类别行维持原样。
  for (let i = blocks.length - 1; i > 0; i -= 1) {
    const block = blocks[i];
    if (!('wide' in block) || block.wide.id !== 'category') continue;
    const prev = blocks[i - 1];
    if (!prev || !('region' in prev)) continue;
    prev.region.right = [...prev.region.right, block.wide];
    blocks.splice(i, 1);
  }

  const regionLeftCm = (region: Region): number => unitCm * region.leftSpan;
  const regionRightCm = (region: Region): number => contentCm - regionLeftCm(region);

  // 有章头（紧凑章头 / 章扉页残段）时让出 2.4cm。
  const headingCm = params.heading && params.heading.length > 0 ? 2.4 : 0;

  const analysis = photo.status === 'success' ? photo.analysis : undefined;
  const textCm = (text: string, widthCm: number, sizePt: number, linePt: number): number => {
    const body = normalizeText(text);
    if (!body) return 0;
    const font = makeFont('serif', sizePt, linePt);
    const lines = measureLines(body, Math.max(12, widthCm * 10 - 6), font);
    return (lines * lineHeightMm(font)) / 10;
  };
  // 字号与行距必须跟 body.ts 的 compact 口径完全一致，估高才不会「以为装得下、实际溢出一页」。
  // 0.9.4：0.9.0 把 compact 行距从 ×0.84 放宽到 ×0.92、字号取 0.5pt 网格，
  // 这里没跟着改 —— 每页文字高度少算 9.5%，正是「类别」被挤成孤行页的直接原因。
  const compactPt = (pt: number): number => Math.round(pt * 0.8 * 2) / 2;
  const compactLine = (pt: number): number => pt * 0.92;
  const estimateCm = (id: PhotoBlockId, widthCm: number): number => {
    switch (id) {
      case 'image':
        return 0;
      case 'title':
        return textCm(analysis?.title ?? '', widthCm, compactPt(14.5), compactLine(19)) + 0.55;
      case 'story':
        return textCm(analysis?.story ?? '', widthCm, compactPt(9.2), compactLine(15.5)) + 0.5;
      case 'technique': {
        if (!analysis) return 0;
        const used = TECHNIQUE_KEYS.filter((key) => (analysis.technique[key] ?? '').trim().length > 0);
        if (used.length === 0) return 0;
        const each = used.reduce(
          (sum, key) =>
            sum + textCm(`${key} · ${analysis.technique[key]}`, widthCm, compactPt(8.4), compactLine(14.3)),
          0,
        );
        return 0.65 + each + used.length * 0.12;
      }
      case 'score':
        // flat-blocks 窄栏时 6 个维度一行一个（7 行），宽栏两列（4 行）。
        return widthCm < 6 ? 3.85 : 2.85;
      case 'advice': {
        if (!analysis) return 0;
        const all = [...(analysis.whyGood ?? []), ...(analysis.improve ?? []), ...(analysis.imitate ?? [])]
          .join('');
        return all.trim() ? textCm(all, widthCm, compactPt(9), compactLine(12)) + 1.2 : 0;
      }
      case 'params':
      case 'exif':
        return 1.05;
      case 'tags':
        return analysis && analysis.tags.length > 0
          ? textCm(analysis.tags.map((t) => '#' + t).join(' '), widthCm, compactPt(9), compactLine(12)) + 0.75
          : 0;
      case 'mood':
        return analysis && analysis.mood.trim()
          ? textCm(`氛围：${analysis.mood}`, widthCm, compactPt(9), compactLine(12)) + 0.6
          : 0;
      case 'alt':
        return analysis && analysis.alt.trim()
          ? textCm(analysis.alt, widthCm, compactPt(8.5), compactLine(11.5)) + 0.55
          : 0;
      case 'category':
        return 1.05;
      default:
        return 0.9;
    }
  };

  const dropped = new Set<PhotoBlockId>();
  const blocksWithContent = (): Block[] =>
    blocks
      .map((block) => {
        if ('wide' in block) return dropped.has(block.wide.id) ? null : block;
        const left = block.region.left.filter((c) => !dropped.has(c.id));
        const right = block.region.right.filter((c) => !dropped.has(c.id));
        return left.length + right.length > 0 ? { region: { ...block.region, left, right } } : null;
      })
      .filter((block): block is Block => block !== null);

  const textHeightOf = (list: Block[]): number =>
    list.reduce((sum, block) => {
      if ('wide' in block) {
        const h = estimateCm(block.wide.id, contentCm);
        return sum + h + (h > 0 ? 0.16 : 0);
      }
      const { region } = block;
      const leftCm = regionLeftCm(region) - 0.4;
      const rightCm = regionRightCm(region) - 0.4;
      const leftH = region.left.reduce((s, c) => s + estimateCm(c.id, leftCm), 0);
      const rightH = region.right.reduce((s, c) => s + estimateCm(c.id, rightCm), 0);
      return sum + Math.max(leftH, rightH) + 0.3;
    }, 0);

  // 0.9.4：Word 的断页比我们的估算宽松不了多少，留 0.55cm 时仍有整块元数据掉到下一页、
  // 单独印出「氛围 / 类别」两行（实测 56% 空白页）。留够两行正文（1.2cm）让它落在页内，
  // 代价是极少数页会少排一块元数据 —— 比多出一整页空白划算。
  // 并排页右栏的真实文字宽度比「栏宽 − 0.25」还要窄 0.28cm：表格单元格里侧压着
// COLUMN_GAP_TWIPS(300) 的栏间距，Word 拿它当内边距。估算、渲染、让位三处必须用同一个数，
// 否则估算说「放得下」而 Word 多排一行，就多出一整页空白。
  const MIN_IMAGE_CM = 5.6;
  const YIELD_ORDER: PhotoBlockId[] = [
    'alt',
    'mood',
    'tags',
    'exif',
    'category',
    'score',
    'advice',
    'story',
  ];
  let kept: Block[] = blocksWithContent();
  let textHeightCm = textHeightOf(kept);
  for (;;) {
    if (textHeightCm + MIN_IMAGE_CM <= contentHeightCm - headingCm - PAGE_TAIL_RESERVE_CM) break;
    const victim = YIELD_ORDER.find(
      (id) =>
        !dropped.has(id) &&
        kept.some((b) =>
          'wide' in b ? b.wide.id === id : [...b.region.left, ...b.region.right].some((c) => c.id === id),
        ),
    );
    if (!victim) break;
    dropped.add(victim);
    kept = blocksWithContent();
    textHeightCm = textHeightOf(kept);
  }
  // 0.8.9：图给到「剩下的空间」为止。
  // 原来硬顶 13cm，横构图照片按 3:2 算只占 16.6/1.5=11cm 高就被宽度卡住，
  // 而这一页预算算的是 13cm —— 差出来的 2cm 全变成页底的空白，
  // 一张张翻过去就是「每页都排到一半」。现在上限放到 18cm（A4 版心高才 25.3），
  // 横构图仍然被宽度卡住，竖构图则真的能吃满高度。
  const imageAspect = params.image ? params.image.width / Math.max(1, params.image.height) : 1.5;
  let { frameCm: imageHeightCm, fillCm: imageFillCm } = imageBudgetCm({
    contentHeightCm,
    contentCm,
    headingCm,
    textHeightCm,
    aspect: imageAspect,
  });

  for (;;) {
    if (textHeightCm + imageFillCm <= contentHeightCm - headingCm - PAGE_TAIL_RESERVE_CM) break;
    const victim = YIELD_ORDER.find(
      (id) =>
        !dropped.has(id) &&
        kept.some((b) =>
          'wide' in b
            ? b.wide.id === id
            : [...b.region.left, ...b.region.right].some((c) => c.id === id),
        ),
    );
    if (!victim) break;
    dropped.add(victim);
    kept = blocksWithContent();
    textHeightCm = textHeightOf(kept);
    ({ frameCm: imageHeightCm, fillCm: imageFillCm } = imageBudgetCm({
      contentHeightCm,
      contentCm,
      headingCm,
      textHeightCm,
      aspect: imageAspect,
    }));
  }

  // 标题区是正文上方的一个 wide 块，竖构图并排页的右栏预算必须扣掉它，
  // 否则右栏会多排两行，Word 再把末尾几块推到下一页。
  const TITLE_ZONE_CM = 2.6;
  const hasTitleBlock = kept.some((b) => 'wide' in b && b.wide.id === 'title');
  // estimateCm('title') 只算字，不含「分隔线段 + 题后 6pt + 图前 10pt」这些固定开销，
  // 这里补 1.0cm 才是标题区的真实高度。
  const titleNaturalCm = hasTitleBlock ? estimateCm('title', contentCm) + 1.0 : 0;
  const titlePadCm = hasTitleBlock ? Math.max(0, TITLE_ZONE_CM - titleNaturalCm) : 0;
  // 并排页里标题实际吃掉的高度（自然高度与保底高度取大者）。
  const titleZoneCm = hasTitleBlock ? Math.max(TITLE_ZONE_CM, titleNaturalCm) : 0;

  // 0.9.4：竖构图并排页（图左、文字右）走的是另一套预算 —— 图吃满整页高，文字只受
  // 「版心高 − 章头」约束，而右栏最窄只到 4.9cm，且这条分支原来根本没有让位逻辑。
  // 一旦右栏搁不下，Word 就把末尾几块（氛围 / 类别）推到下一页，
  // 于是多出一页只有两行字的、页底空 56% 的页面。这里按同一套优先级先让位：
  // 宁可这一页少印一条元数据，也不要多印一整页空白。
  {
    const narrowImageWidth = Math.min(contentCm, imageFillCm * imageAspect);
    if (narrowImageWidth < contentCm - 6) {
      const narrowFullHCm = contentHeightCm - headingCm - 0.4 - titleZoneCm;
      const narrowMaxTextCm = contentCm - Math.max(contentCm * 0.45, 0.25);
      // 必须按 narrowPair 真正会采用的那一栏宽度来判断，否则「最窄放得下」会漏判：
      // narrowPair 从 4.9cm 往宽扫、取第一个放得下的宽度，一个都不放得下时退回最宽档，
      // 而估算与 Word 实排之间还有几毫米的差 —— 漏判一次就是一整页空白。
      const innerIdsNow = (): PhotoBlockId[] => {
        const ids: PhotoBlockId[] = [];
        for (const block of kept) {
          if ('wide' in block) continue;
          for (const cell of [...block.region.left, ...block.region.right]) ids.push(cell.id);
        }
        return ids;
      };
      // 再留一行文字的余量：估算与 Word 实排之间还差半个行距（compactLine 比真实行距小 8%）。
      const narrowFits = (): boolean => {
        const ids = innerIdsNow();
        const hi = Math.min(narrowMaxTextCm, 6.4);
        for (let cand = 4.9; cand <= hi + 0.001; cand += 0.2) {
          const h = ids.reduce((sum, id) => sum + estimateCm(id, narrowTextWidthCm(cand)), 0);
          if (h + PAGE_TAIL_RESERVE_CM <= narrowFullHCm) return true;
        }
        return false;
      };
      /**
       * 1.0.0.1：`category` 的位置保持「先丢」—— 它只有一行 1.05cm，
       * 让位时最便宜；但**排版上不再让它当孤行**（见 buildCanvasBandsSection 里
       * 把通栏 category 并进上一个两栏段右栏的那段）。
       * 一度把 category 挪到 `tags` 之后「保住这条信息」，实测（real20，22 页）
       * 结果是它在 3 页里挤掉了「氛围」整行 —— 少掉的正文比多印的一行类别更亏，
       * 打出来的总字数反而比改前少 24 字。所以这里恢复原顺序：
       * 宁可这一页不印类别，也不拿它去换掉氛围。
       */
      const NARROW_YIELD: PhotoBlockId[] = [
        'alt',
        'category',
        'mood',
        'tags',
        'advice',
        'score',
        'exif',
      ];
      for (;;) {
        if (narrowFits()) break;
        const victim = NARROW_YIELD.find(
          (id) =>
            !dropped.has(id) &&
            kept.some((b) =>
              'wide' in b
                ? b.wide.id === id
                : [...b.region.left, ...b.region.right].some((c) => c.id === id),
            ),
        );
        if (!victim) break;
        dropped.add(victim);
        kept = blocksWithContent();
      }
      textHeightCm = textHeightOf(kept);
    }
  }

  // 0.8.9：把这一页的「处方」记下来，导出后交给体检（不用再解析 docx）
  {
    const printed: PhotoBlockId[] = [];
    for (const block of kept) {
      if ('wide' in block) printed.push(block.wide.id);
      else {
        for (const cell of block.region.left) printed.push(cell.id);
        for (const cell of block.region.right) printed.push(cell.id);
      }
    }
    recordWordPage({
      photoId: photo.id,
      blocks: printed,
      dropped: YIELD_ORDER.filter((id) => dropped.has(id)),
      imageHeightCm: imageFillCm,
      textHeightCm,
      contentHeightCm,
    });
  }

  const mkCtx = (widthCm: number): BlockContext => ({
    photo,
    index,
    image,
    settings: {
      ...settings,
      includeStory: true,
      includeTechnique: true,
      includeTags: true,
      includeMood: true,
      includeAlt: true,
      includeScoreDetail: true,
      captionUnderImage: true,
    },
    analysis: photo.status === 'success' ? photo.analysis : undefined,
    contentCm: widthCm,
    imageRoomCm: imageHeightCm,
    imageFrame: { widthCm, heightCm: imageHeightCm },
    sticky: false,
    compact: true,
  });

  const render = (
    list: PhotoBlockId[],
    widthCm: number,
    lead: boolean,
    overrideCtx?: BlockContext,
  ): (Paragraph | Table)[] => {
    const ctx = overrideCtx ?? mkCtx(widthCm);
    const out: (Paragraph | Table)[] = [];
    list.forEach((id, i) => {
      const isFirst = i === 0;
      const isTail = i === list.length - 1;
      const flat = renderFlatBlock({ id, analysis: ctx.analysis, widthCm, index });
      if (flat && flat.length > 0) {
        out.push(...flat);
        return;
      }
      out.push(
        ...renderBlock(
          id,
          ctx,
          { pageBreakBefore: lead && isFirst && !params.heading?.length },
          isTail && !lead,
          true,
        ),
      );
    });
    return out;
  };

  const out: (Paragraph | Table)[] = [];
  if (params.heading && params.heading.length > 0) out.push(...params.heading);
  // 分页必须放在表格外面：Word 不认表格单元格里的 pageBreakBefore。
  if (params.pageBreakBefore) out.push(new Paragraph({ pageBreakBefore: true, children: [] }));

  // 0.8.8：内容不满一页时，把整块「版」往下推一点，让它在页心里坐得稳。
  // 全部顶死在页首、底下空一大片，读起来像「排到一半没内容了」；
  // 画册里这种单张版都是把图版放在光学中心。
  // 0.8.9：按「图实际占多高」算剩余 —— 横构图被宽度卡住时会有余量，
  // 这时候把它对半分到页首和页底，一页就真的满了（原来是全堆在页底）。
  // 0.8.10：竖构图的并排版式由下面自己算页心留白，这里不再重复补。
  // 0.9.1：页首留白统一收到一指宽。
  // 0.8.8 起按「版心居中」补顶部留白（最多 6cm），初衷是别让整块顶死在页首、底下空一大片。
  // 但一本画册翻起来，每页标题落在不同的高度（这页 1.5cm、下页 4cm）比页底留白更露怯 ——
  // 读者看到的是「每页版心都不一样」。现在标题一律紧接页眉，多余的高度留在页底。
  const imageWidthCm = Math.min(contentCm, imageFillCm * imageAspect);
  const besideImage = imageWidthCm < contentCm - 6;
  const slackCm =
    contentHeightCm - headingCm - textHeightCm - imageFillCm - titlePadCm;
  // 1.0.0.1：与单栏流式（buildSingleFlowSection）同一套余量口径 ——
  // 页首按缺口给三成、上限 2.0cm，其余留页底。原因见那边的注释：
  // 横图被纸宽锁死在 11.07cm 高，缺口是物理的，全堆页底就成了「没印完」。
  if (!besideImage && slackCm > 0.8) {
    out.push(spacerParagraph(Math.min(Math.max(slackCm * 0.3, 0.6), 2.0, slackCm / 2)));
  }

  const cellMargin = { top: 0, bottom: 0, left: 0, right: 0 };

  /**
   * 0.8.10：竖构图照片只有半幅宽 —— 右边那半页白是整个 Word 版最扎眼的空白。
   * 量出来这页的图确实窄（图宽 < 版心宽 − 6cm）时改成真正的两栏画册页：
   *
   *    标题
   *    ┌ 照片 ──────┬ 正文 …                     ┐
   *    │            │ 参数 · 拍摄手法 · 评分      │
   *    │            │ 标签 / 氛围 / 无障碍        │
   *    └────────────┴────────────────────────────┘
   *    类别
   *
   * 竖构图照片本来就该独占一栏，文字另起一栏往下走 —— 这是画册里最常见的跨页方式。
   * 之前「上图下字」的排法在竖构图上会留下一条贯穿整页的右半页白，
   * 一张张翻过去就是「每页都空一半」。
   * 横构图照片本来就是通栏大图，走原来的「图 + 两栏区」不变。
   */
  /**
   * 并排时照片能长到整页高（只留标题和一指尖呼吸）——文字已经挪到右栏，
   * 图变高、页就排满了。
   */
  /**
   * 窄图并排时，文字那栏的阅读顺序：先正文，再参数/手法，最后元数据。
   *
   * 1.0.0.1：`category` 从末尾挪到 `exif` 之后。它和参数、器材属于同一类元数据，
   * 排在末尾时会单独成为「类别：xxx」一行、孤零零吊在下面 —— 用户实测反馈的
   * 就是这一行。挪到元数据组里之后，它要么和 params/exif 一起被读作一组，
   * 要么整组一起被 NARROW_YIELD 让位掉，不会再出现单行孤悬。
   */
  const NARROW_ORDER: PhotoBlockId[] = [
    'story',
    'params',
    'exif',
    'category',
    'technique',
    'score',
    'advice',
    'tags',
    'mood',
    'alt',
  ];
  const narrowRank = (id: PhotoBlockId): number => {
    const i = NARROW_ORDER.indexOf(id);
    return i < 0 ? NARROW_ORDER.length : i;
  };

  const renderWithFrame = (
    list: PhotoBlockId[],
    widthCm: number,
    lead: boolean,
    frameHeightCm: number,
  ): (Paragraph | Table)[] => {
    if (Math.abs(frameHeightCm - imageHeightCm) < 0.01) return render(list, widthCm, lead);
    const ctx = mkCtx(widthCm);
    return render(list, widthCm, lead, {
      ...ctx,
      imageRoomCm: frameHeightCm,
      imageFrame: { widthCm, heightCm: frameHeightCm },
    });
  };

  for (let i = 0; i < kept.length; i += 1) {
    const block = kept[i];
    const next = kept[i + 1];
    const narrowPair =
      'wide' in block && block.wide.id === 'image' && besideImage && next && 'region' in next;
    if (narrowPair && next && 'region' in next) {
      const region = next.region;
      const textIds = [...region.left, ...region.right]
        .map((c) => c.id)
        .sort((a, b) => narrowRank(a) - narrowRank(b));
      // 0.9.1：竖构图这一页的两栏比例，按「让照片能长高」来定，而不是按画布上原来的左栏宽。
  // 文字挪到右边之后左栏不再需要给正文留位置，所以照片可以吃更宽的一栏。
  //
  // 0.8.10：右栏宽度反过来由「文字在满页高度里放得下」推出来，从 6.4cm 起一路收窄，
  // 取第一个「文字高度 ≤ 版心高 − 标题」的宽度，剩下的全部给照片。
  // 0.9.1 修正：原来从宽往窄找、取到的是「最宽也放得下」的宽度，照片被压成 13cm 高，
  // 一页上下各空 4cm；改成从窄往宽找，取「最窄还放得下」的宽度 ——
  // 文字栏窄一点（下限 17 个汉字一行），照片就能一路长到 17cm 以上，页面自然排满。
  const aspect = Math.max(0.2, imageAspect);
  // 扣掉标题区：标题在正文上方，不占右栏，但占这一页的高度。
  const fullHCm = contentHeightCm - headingCm - 0.4 - titleZoneCm;
  const maxTextCm = contentCm - Math.max(contentCm * 0.45, 0.25);
  let rightW = Math.min(maxTextCm, 6.4);
  for (let cand = 4.9; cand <= Math.min(maxTextCm, 6.4) + 0.001; cand += 0.2) {
    const textH = textIds.reduce((sum, id) => sum + estimateCm(id, narrowTextWidthCm(cand)), 0);
    rightW = cand;
    if (textH <= fullHCm) break;
  }
  rightW = Math.min(maxTextCm, Math.max(4.9, rightW));
      // 照片能长到满页高时，按满页高反推它要多宽；拿不到那么宽就让右栏来兜。
      const leftW = contentCm - rightW;
      // 文字侧若已经很满，照片再按满页高放就会把最后一行顶到下一页；
      // 让照片退半厘米，换成整页不留洞。
      const textNeedCm = textIds.reduce((sum, id) => sum + estimateCm(id, narrowTextWidthCm(rightW)), 0);
      const roomForImageCm = fullHCm - Math.max(0, textNeedCm + PAGE_TAIL_RESERVE_CM - fullHCm);
      const imageHCm = Math.max(6.6, Math.min(fullHCm, roomForImageCm, (leftW - 0.25) / aspect));
      const leftTwips = Math.round(leftW * 567);
      const rightTwips = Math.round(rightW * 567);
      const imageKids = renderWithFrame(['image'], leftW - 0.25, false, imageHCm);
      // 渲染宽度必须和估算一致，否则 Word 按更窄的宽度折行、多出一两行
      const textKids = render(textIds, narrowTextWidthCm(rightW), false);
      // 0.9.1：原来整块在页心里居中，页首留白最多 5.5cm。
      // 实际印出来是「标题在上面，图片往下掉两厘米才开始」，翻页时标题位置一页一个样，
      // 读起来像没排完。改成只在页首留一指呼吸（≤0.6cm），标题紧接图片，
      // 多出来的高度全部给照片（右边那个 rightW 的扫描方向已经改过）。
      const textHCm = textIds.reduce((sum, id) => sum + estimateCm(id, narrowTextWidthCm(rightW)), 0);
      const blockHCm = Math.max(imageHCm, textHCm + 0.4);
      // 标题区已经补过呼吸，这里再补一次就是「并排页整体下移 0.6cm」，
      // 翻页时图片上沿和通栏页不在一条线上。没有标题区时才补。
      const padCm =
        titleZoneCm > 0
          ? 0
          : Math.max(0, Math.min(0.6, (contentHeightCm - headingCm - blockHCm) / 2));
      if (padCm > 0.25) out.push(spacerParagraph(padCm));
      out.push(
        new Table({
          width: { size: Math.round(contentCm * 567), type: WidthType.DXA },
          layout: TableLayoutType.FIXED,
          columnWidths: [leftTwips, rightTwips],
          borders: NO_BORDERS,
          rows: [
            new TableRow({
              cantSplit: false,
              children: [
                new TableCell({
                  width: { size: leftTwips, type: WidthType.DXA },
                  verticalAlign: VerticalAlign.TOP,
                  margins: { ...cellMargin, right: COLUMN_GAP_TWIPS },
                  children: imageKids.length > 0 ? imageKids : [new Paragraph({ text: '' })],
                }),
                new TableCell({
                  width: { size: rightTwips, type: WidthType.DXA },
                  verticalAlign: VerticalAlign.TOP,
                  margins: { ...cellMargin, left: COLUMN_GAP_TWIPS },
                  children: textKids.length > 0 ? textKids : [new Paragraph({ text: '' })],
                }),
              ],
            }),
          ],
        }),
      );
      i += 1; // 这个 region 已经吃掉了
      continue;
    }
    if ('wide' in block) {
      out.push(...render([block.wide.id], contentCm, false));
      // 标题区的固定开销补在这里，图片上沿才是同一条线。
      if (block.wide.id === 'title' && titlePadCm > 0.05) {
        out.push(spacerParagraph(titlePadCm));
      }
      continue;
    }
    const { region } = block;
    const leftTwips = Math.round(regionLeftCm(region) * 567);
    const rightTwips = Math.round(regionRightCm(region) * 567);
    const leftKids = render(
      region.left.map((c) => c.id),
      regionLeftCm(region) - 0.4,
      false,
    );
    const rightKids = render(
      region.right.map((c) => c.id),
      regionRightCm(region) - 0.4,
      false,
    );
    out.push(
      new Table({
        width: { size: Math.round(contentCm * 567), type: WidthType.DXA },
        layout: TableLayoutType.FIXED,
        columnWidths: [leftTwips, rightTwips],
        borders: NO_BORDERS,
        rows: [
          new TableRow({
            cantSplit: false,
            children: [
              new TableCell({
                width: { size: leftTwips, type: WidthType.DXA },
                margins: { ...cellMargin, right: COLUMN_GAP_TWIPS },
                children: leftKids.length > 0 ? leftKids : [new Paragraph({ text: '' })],
              }),
              new TableCell({
                width: { size: rightTwips, type: WidthType.DXA },
                margins: { ...cellMargin, left: COLUMN_GAP_TWIPS },
                children: rightKids.length > 0 ? rightKids : [new Paragraph({ text: '' })],
              }),
            ],
          }),
        ],
      }),
    );
  }

  // 1.0.0.1：最后一张表正好压到版心底时，Word 会在表格后面补一个隐藏空段，
  // 那个空段被挤到下一页，读者看到的就是「正文排完了，却多一张白纸」。
  // 显式补一个 1pt 高的空段占住这个位置，白页就没了。
  const lastOut = out[out.length - 1];
  if (lastOut instanceof Table) {
    out.push(new Paragraph({ spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT }, children: [] }));
  }
  return out;
}

export interface SingleFlowParams {
  photo: Photo;
  index: number;
  image: EncodedImage;
  settings: ExportSettings;
  contentCm: number;
  contentHeightCm: number;
  heading?: (Paragraph | Table)[];
  pageBreakBefore?: boolean;
  /**
   * 1.0.0.1：把图片高度压到这个上限以内（仍按原画幅等比缩放，绝不裁图）。
   * 只有「横构图两图同页」这条链路会用 —— 一张 3:2 横图吃满版心宽时高度被锁在
   * 16.6 / 1.5 = 11.07cm，一页一张只剩页底一大块白；两张并排（上下叠）时每张
   * 各给 11cm 上下，正好把 25.3cm 的版心填满。
   */
  imageHeightCapCm?: number;
  /**
   * 1.0.0.1：只印这些板块（顺序仍由 layoutOrder 决定）。
   * 两图同页时，照片旁边那条长正文会把第二张图顶到下一页，
   * 所以这条链路只保留「标题 / 图注 / 正文」，其余板块（拍摄手法、评分、
   * 无障碍）仍留在它们原本独占整页时才印的位置。
   */
  only?: PhotoBlockId[];
}

/**
 * 0.6.3：Word 的「单栏流式」版面 —— 纯段落，零嵌套表、零固定行高。
 *
 * 为什么最终选了它：Word/LibreOffice 里 `HeightRule.EXACT` 不裁内容，
 * 单元格里再嵌小表（评分/建议/参数）会让整行失真，渲染出来就是字压字；
 * 而 12×24 网格在 A4 上为了塞下 14 个板块，行高被压到 1cm 上下，
 * 中文正文一换行就顶出去。单栏流式没有这些问题：段落自然往下排，
 * 排满一页就翻页，永远不会重叠、不会裁切。
 *
 * 用户自定义的「顺序」仍然被尊重（用 layoutOrder 决定板块先后），
 * 只是「格子位置」在 Word 里让位给可读性；PDF 走的是排版台的绝对坐标。
 */
export function buildSingleFlowSection(params: SingleFlowParams): (Paragraph | Table)[] {
  const { photo, index, image, settings, contentCm, contentHeightCm } = params;
  const analysis = photo.analysis;
  if (!analysis) return [];

  const order = layoutOrder(resolveLayout(settings));
  // 0.8.5：单栏流式也要跟画布一致。
  // resolveLayout 会按 settings.blocks 推出一套 include* 开关，但 document.ts 传给这里的
  // settings.blocks 已经换成画布上的 items，两个来源一错位，「画布上明明摆着拍摄手法 /
  // 标签 / 氛围 / 无障碍，Word 里却一个都没有」（PDF 有、Word 没有，用户说「根本不是一个样子」）。
  // 所以这里直接以解析出来的 order 为准重算开关 —— 画布上有的块，Word 一定印。
  const included = new Set<PhotoBlockId>(order);
  const openSettings = {
    ...settings,
    useGrid: false,
    includeStory: included.has('story') || settings.includeStory !== false,
    includeTechnique:
      included.has('technique') || included.has('params') || included.has('score') || included.has('advice'),
    includeTags: included.has('tags'),
    includeMood: included.has('mood'),
    includeAlt: included.has('alt'),
  } as ExportSettings;
  let ids: PhotoBlockId[] = order.filter((id) => id !== 'image');
  // 1.0.0.1：两图同页只保留指定的几块，其余板块在独占页时才印（见 SingleFlowParams.only）
  if (params.only && params.only.length > 0) {
    const keep = new Set<PhotoBlockId>(params.only);
    ids = ids.filter((id) => keep.has(id));
  }
  const out: (Paragraph | Table)[] = [];

  // 0.6.4：字号层级不再各写一套，统一从 typography 的令牌取 —— 与 PDF 同源，
  // 屏幕上是什么样，纸上就是什么样。
  const style = pageStyle(settings.pageStyle);
  const bodyFont = bodyFontOption(settings.bodyFont).word;
  const headFont = headFontOption(settings.headFont).word;
  const inkColor = (spec: TypeSpec): string =>
    spec.color === 'soft'
      ? toDocxColor(WORD_COLORS.midGray)
      : spec.color === 'accent'
        ? '#8A5A3B'
        : toDocxColor(WORD_COLORS.nearBlack);
  const run = (spec: TypeSpec, text: string, font = bodyFont) =>
    new TextRun({
      font: { ascii: 'Times New Roman', hAnsi: 'Times New Roman', eastAsia: font, hint: 'eastAsia' },
      size: Math.round(spec.sizePt * 2),
      bold: spec.weight >= 600,
      color: inkColor(spec),
      text,
    });
  const mmPt = (mm: number): number => Math.round(mm * 2.8346);

  if (params.heading && params.heading.length > 0) out.push(...params.heading);

  const headingCm =
    params.heading && params.heading.length > 0 ? (params.heading.length === 1 ? 1.9 : 5.0) : 0;
  const widthCm = contentCm;

  // 图能占多高，得先算清文字要占多少 —— 否则一张照片连同文字会溢到第二页，
  // 正是用户说的「图和字分到两页」。这里按字数估行数（中文 1em、西文 0.55em）。
  const innerCm = contentCm - 0.5;
  const need = (text: string | undefined, pt: number, ratio = 1.7): number => {
    if (!text || !text.trim()) return 0;
    // 1.06 是实测校准系数：比 LibreOffice 实际排出来的略高一点，宁可少放一块也不溢出
    return measureTextCm(text, innerCm, pt, ratio).needCm * 1.06;
  };
  const adviceText = [
    ...(analysis.whyGood ?? []),
    ...(analysis.improve ?? []),
    ...(analysis.imitate ?? []),
  ].join(' ');
  const techniqueText = [
    analysis.technique?.composition,
    analysis.technique?.lighting,
    analysis.technique?.color,
    analysis.technique?.lens,
    analysis.technique?.post,
  ]
    .filter(Boolean)
    .join(' ');
  const costOf = (id: PhotoBlockId): number => {
    // 0.8.5：没有内容的块不占高度。以前 `total` 对每个 id 都按一个固定值累加
    // （标签/氛围/类别/无障碍各 0.9cm、评分 2.4cm），照片缺这些字段时估高凭空多出
    // 五六厘米 —— 预算被吃掉，照片只好缩小，页底就空掉半页。
    if (!blockHasContent(id, photo, openSettings)) return 0;
    if (id === 'story') return need(analysis.story, 10.5) + 0.7;
    if (id === 'score') return 2.4;
    if (id === 'advice') return adviceText.trim() ? need(adviceText, 9.5) + 2.4 : 0;
    if (id === 'technique') return techniqueText.trim() ? need(techniqueText, 9.5) + 1.2 : 0;
    if (id === 'params') return 0.95;
    if (id === 'exif') return 0.95;
    if (id === 'title') return 1.7;
    if (id === 'index') return 0.95;
    return 0.9;
  };
  // 一页装不下时按优先级让位：先砍「解读」类，正文与图永远保留
  // alt/mood/category 与图注、标签重复，最先让位；接着是解读类；正文和拍摄手法永远保留
  const DROP_ORDER: PhotoBlockId[] = [
    'alt',
    'mood',
    'category',
    'advice',
    'params',
    'exif',
    'tags',
    'score',
  ];
  const MIN_IMAGE = 6.2;
  const MAX_IMAGE = 17;
  let total = ids.reduce((sum, id) => sum + costOf(id), 0);
  // 0.8.3：照片高度改成「这一页剩下的高度」，不再是恒定 60% 页高。
  // 原来固定 15cm（或 60% 页高）时，文字一多，图就被 Word 推到下一页，
  // 标题和说明留在上一页 —— 用户反馈的「word 导出更乱、直接不同一页」就是这个。
  // 现在先把文字与标题占的高度扣掉，剩下的全给照片（下限 MIN_IMAGE，上限 MAX_IMAGE），
  // 再按画幅比收一次：竖图的高其实由纸宽决定，给太高只会被等比缩回去。
  // 0.8.5：`costOf` 是保守估计（每个块都带了一段 padding），实测排出来比估算矮不少，
  // 结果照片只有 7cm 高、页底空掉一大块（用户：「拍出来一半是白纸」）。
  // 这里按 0.85 折算估高，让照片尽量吃满「纸宽决定的高度」。
  const TEXT_ESTIMATE_SLACK = 0.85;
  const aspect = image.width > 0 && image.height > 0 ? image.width / image.height : 0;
  const fitImageH = (available: number): number => {
    let next = Math.min(MAX_IMAGE, Math.max(MIN_IMAGE, available));
    if (aspect > 0) next = Math.min(next, Math.max(MIN_IMAGE, widthCm / aspect));
    return next;
  };
  const budget = (): number => contentHeightCm - total * TEXT_ESTIMATE_SLACK - headingCm - 2.2;
  let imageH = fitImageH(budget());
  for (const drop of DROP_ORDER) {
    if (budget() >= imageH) break;
    if (!ids.includes(drop)) continue;
    ids = ids.filter((id) => id !== drop);
    total -= costOf(drop);
    imageH = fitImageH(budget());
  }
  // 仍然装不下（文字本身就超过一页）时，照片退到下限，让文字自己翻页，别把图挤走
  while (budget() < imageH && imageH > MIN_IMAGE) {
    imageH = Math.max(MIN_IMAGE, imageH * 0.88);
  }

  // 1.0.0.1：两图同页时给一个硬上限（每张图最多占多少高）。
  // 这里不改等比缩放的规则，只在「按画幅比算出来的高度」上再压一刀 ——
  // 图仍然完整不裁，只是不再吃满版心宽，把省下的高度让给同一页的第二张图。
  const heightCap = params.imageHeightCapCm && params.imageHeightCapCm > 0 ? params.imageHeightCapCm : 0;
  if (heightCap > 0) imageH = Math.min(imageH, heightCap);
  const imageFrame = {
    widthCm,
    heightCm: imageH,
  };

  // 1.0.0.1：横构图单图页的余量分配（用户实测最刺眼的一处）。
  //
  // 先讲清物理边界，免得以后再折腾：3:2 横图在 A4 版心（16.6cm）里，
  // 高度由纸宽锁死在 16.6/1.5 = 11.07cm，而版心高 25.3cm —— 一图一页时
  // 无论怎么放大都填不满，缺口是纸宽与画幅比决定的，不是算法漏算。
  // 0.8.3 把余量对半分到页首（上限 6cm），标题落点每页都不一样，翻起来像没排完；
  // 0.9.1 又把它一压到 0.8cm，等于把十几厘米的缺口整块堆到页底
  // （实测 normal 的 4 个横图页 gapPct 46.1%，页底空 330pt）。
  //
  // 现在：用「版心高 − 图高 − 未打折的文字估高」算真正会空出来的高度 emptyCm，
  // 只在 emptyCm ≥ 4cm（明显是横图被纸宽卡住、不是文字排满）时才补页首呼吸，
  // 取六成、上限 7cm，剩下的留给页底图注与页脚。
  // 用未打折的 total 而不是 budget() 的 0.85 折算版，是因为打折后会误判「还有空」，
  // 把最后几行挤到下一页（实测 grid-chapter 因此多出一整页）。
  // 同时保留下限：0.9.1 那「一指呼吸」（≤0.8cm）依然保留，
  // 免得文字刚好卡满的页（超长正文）因为换了公式反而把图顶高、页底多出空白。
  const slackCm = Math.max(0, budget() - imageH);
  const emptyCm = Math.max(0, contentHeightCm - headingCm - imageH - total);
  const legacyAir = Math.min(slackCm / 2, 0.8);
  const extraAir = emptyCm >= 4 ? Math.min(emptyCm * 0.6, 7) : 0;
  // 1.0.0.1：两图同页时不要这段呼吸 —— 那页的「空」是要留给第二张图的，
  // 在这里补 5~7cm 页首空白会把第二张图直接顶到下一页，比留白更糟。
  const topAirCm = heightCap > 0 ? 0 : Math.max(legacyAir >= 0.5 ? legacyAir : 0, extraAir);
  if (topAirCm >= 0.5) out.push(spacerParagraph(topAirCm));

  const render = (id: PhotoBlockId) => {
    // 0.6.4：这几个块改用画册口径重写（左对齐、固定行距、无满宽分隔线），
    // 其余块仍走原来的 flat/块渲染器，避免一次性改动太大。
    if (id === 'title') {
      const text = (analysis.title || photo.fileName || '').trim();
      if (!text) return [];
      // 0.7.7：长标题按字数让字号，和 PDF 同一套口径，避免 16pt 硬挤成两行
      const chars = [...text].length;
      const scale = chars > 20 ? 0.72 : chars > 14 ? 0.82 : chars > 10 ? 0.92 : 1;
      const titleSpec =
        scale === 1
          ? style.pageTitle
          : { ...style.pageTitle, sizePt: style.pageTitle.sizePt * scale, linePt: style.pageTitle.linePt * scale };
      return [
        new Paragraph({
          alignment: AlignmentType.LEFT,
          // 0.7.5：标题必须和下面的图片同页 —— 标题落在页底、图片跑到下一页是最难看的排版事故
          keepNext: true,
          spacing: {
            before: 0,
            after: mmPt(4),
            line: Math.round(titleSpec.linePt * 20),
            lineRule: LineRuleType.EXACT,
          },
          children: [run(titleSpec, text, headFont)],
        }),
      ];
    }
    if (id === 'index') {
      // 0.8.3：照片页不再印标题旁的那个序号。
      // 用户的原话是「标题旁边有个小数字这个完全没有必要」，PDF 那边已经去掉；
      // Word 这边原来是把 02 单独一行印在标题上方，占位又显得像页眉残留。
      // 序号这件事改由总览页承担（总览的编号仍受「显示序号」开关控制）。
      return [];
    }
    if (id === 'caption') {
      const title = (analysis.title || photo.fileName || '').trim();
      if (!title) return [];
      // 标题已经印在图片正上方了，图注再印一遍同样的字就是重复 —— 只有标题被让位时才补图注
      if (ids.includes('title')) return [];
      // 图注：编号两位补零 + 全角空格 + 标题，不加冒号（跟 PDF 同一口径）
      return [
        new Paragraph({
          alignment: AlignmentType.LEFT,
          keepLines: true,
          spacing: {
            before: mmPt(2.5),
            after: mmPt(1),
            line: Math.round(style.caption.linePt * 20),
            lineRule: LineRuleType.EXACT,
          },
          children: [
            run(style.captionNum, `${figureNumber(index + 1, style)}　`, headFont),
            run(style.caption, title),
          ],
        }),
      ];
    }
    if (id === 'story') {
      const text = tidyReading(analysis.story ?? '');
      if (!text) return [];
      return [
        new Paragraph({
          alignment: AlignmentType.JUSTIFIED,
          spacing: {
            before: mmPt(6),
            after: 0,
            line: Math.round(style.body.linePt * 20),
            lineRule: LineRuleType.EXACT,
          },
          indent: { firstLine: Math.round(style.body.sizePt * 2 * 20) },
          children: [run(style.body, text)],
        }),
      ];
    }

    const ctx: BlockContext = {
      photo,
      index,
      image,
      settings: openSettings,
      analysis,
      contentCm,
      imageRoomCm: imageFrame.heightCm,
      imageFrame,
      sticky: false,
    };
    const flat = renderFlatBlock({ id, analysis, widthCm: contentCm, index });
    if (flat && flat.length > 0) return flat;
    const res = renderBlock(id, ctx, {}, true, true);

    return res;
  };

  // 标题组（序号 + 标题）紧随其后；在没有标题的版式里也别把图顶到最上面
  const beforeImage = ids.filter((id) => id === 'index' || id === 'title');
  for (const id of beforeImage) out.push(...render(id));

  // 图片始终排在标题之后、正文之前
  const imageCtx: BlockContext = {
    photo,
    index,
    image,
    settings: openSettings,
    analysis,
    contentCm,
    imageRoomCm: imageFrame.heightCm,
    imageFrame,
    sticky: false,
  };
  out.push(...renderBlock('image', imageCtx, {}, false));

  // 0.6.4：图注永远紧跟图片（原来按积木顺序排，图注被挤到「拍摄手法」后面去了）
  const rest = ids.filter((id) => id !== 'index' && id !== 'title');
  const capAt = rest.indexOf('caption');
  if (capAt > 0) {
    rest.splice(capAt, 1);
    rest.unshift('caption');
  }
  for (const id of rest) {
    const part = render(id);
    out.push(...part);
  }
  // 有章头时，章头第一段自己带 pageBreakBefore；再塞一个分页段会多出整张白纸
  if (params.pageBreakBefore && (!params.heading || params.heading.length === 0)) {
    const first = out[0];
    if (first instanceof Paragraph) {
      // 段落只读，改成在 heading 之外再塞一个 1pt 分页段
      out.unshift(
        new Paragraph({
          spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT },
          children: [new PageBreak()],
        }),
      );
    }
  }

  return out;
}

/* ------------------------- 横构图两图同页（1.0.0.1） ------------------------- */

/**
 * 1.0.0.1：把**两张横构图照片排进同一页**。
 *
 * 为什么需要它：一张 3:2 横图在一图一页的版式里，高度被版心宽锁死在
 * 16.6 / 1.5 = 11.07cm，而 A4 版心高 25.3cm —— 无论怎么调页首呼吸，
 * 页底都会剩十几厘米（实测 normal 的 4 个横图页改前 46.1%）。
 * 这是纸宽与画幅比决定的物理上限，靠"分配余量"治不好，
 * 只能让版式本身别让横图独占一页：两张横图上下叠，各自带上标题与图注，
 * 正好把 25.3cm 用满，页底留白降到 10% 以内。
 *
 * 约束（都不能破）：
 *   1. **绝不裁图**：只按原画幅等比缩放，靠 `imageHeightCapCm` 压高度；
 *   2. **标题不跟图分家**：每张图用自己的标题，标题段落仍带 keepNext；
 *   3. **正文放不下就不放**：这条链路只印「标题 / 图注 / 正文」，
 *      拍摄手法、评分、无障碍这类长块留在照片独占整页时才印，
 *      否则一张图的正文就把第二张图顶到下一页，比留白更糟。
 */
export interface LandscapePairParams {
  photos: [Photo, Photo];
  indexes: [number, number];
  images: [EncodedImage, EncodedImage];
  settings: ExportSettings;
  contentCm: number;
  contentHeightCm: number;
  heading?: (Paragraph | Table)[];
  pageBreakBefore?: boolean;
}

/** 这一对横图能不能塞进一页（放不下就退回各自独占一页，不许硬压） */
export function canPairLandscape(
  a: { image: EncodedImage },
  b: { image: EncodedImage },
  // 1.0.0.1：**不允许悄悄丢内容**。两图同页这条链路只印标题/图注/正文，
  // 若任一张还有拍摄手法、评分、建议、标签、氛围、无障碍、参数这类块，
  // 硬塞进一页就得把它们丢掉 —— 那比页底留白更不可接受。
  // 所以先问一句「这两张除了标题和正文还有别的吗」，有就不配。
  extra?: { a: boolean; b: boolean },
): boolean {
  const ratio = (img: EncodedImage): number => (img.height > 0 ? img.width / img.height : 0);
  // 只配「两张都是横构图」的：竖图与方图的高度本来就没被纸宽卡住，
  // 硬配在一起会把竖图压成一条，观感反而更差。
  if (extra && (extra.a || extra.b)) return false;
  return ratio(a.image) >= 1.15 && ratio(b.image) >= 1.15;
}

export function buildLandscapePairSection(params: LandscapePairParams): (Paragraph | Table)[] {
  const { photos, indexes, images, settings, contentCm, contentHeightCm } = params;
  const headingCm = params.heading && params.heading.length > 0 ? (params.heading.length === 1 ? 1.9 : 5.0) : 0;
  const availableCm = contentHeightCm - headingCm;
  // 每张照片除了图，还要印「标题 + 图注 + 一行正文」，按实测留 2.6cm；
  // 页尾再留 0.6cm，免得最后一行正好顶到页脚。
  const perPhotoTextCm = 2.6;
  const imageCapCm = Math.max(6.2, (availableCm - perPhotoTextCm * 2 - 0.6) / 2);

  const out: (Paragraph | Table)[] = [];
  if (params.heading && params.heading.length > 0) out.push(...params.heading);

  photos.forEach((photo, i) => {
    out.push(
      ...buildSingleFlowSection({
        photo,
        index: indexes[i],
        image: images[i],
        settings,
        contentCm,
        contentHeightCm,
        // 第一张可以带章头（已经 push 过了，这里不再传）：
        // 分页只在整对照片的最前面插一次，第二张绝不分页。
        pageBreakBefore: i === 0 ? params.pageBreakBefore : false,
        imageHeightCapCm: imageCapCm,
        // 两图同页只印短块：标题、图注、正文。长块（手法/评分/无障碍）在这条
        // 链路里会各占 2~4cm，一页两张图就装不下 —— 那不是排版问题，是量的问题。
        only: ['title', 'caption', 'story'],
      }),
    );
  });

  return out;
}

/* ------------------------- 画布流式（0.6.6） ------------------------- */

/**
 * 0.6.6：在 Word 里把排版台的「位置」印出来，同时保证不叠字、不裁字。
 *
 * 为什么又要动它：0.6.3 的单栏流式（buildSingleFlowSection）只认板块**顺序**，
 * 用户在 12×24 画布上摆的「图在左、字在右」全被抹平 —— 这就是
 * 「我自己自定义的排版台去导出 word，它并不会生效」。
 * 但 0.6.1 的老网格页（EXACT 行高 + 单元格内嵌小表）会叠字，也不能退回去。
 *
 * 于是折中成「行带（band）」：
 *   1. 把 12×24 画布按所有块的 row / row+rowSpan 切成一列横缝；
 *   2. 往下扫，只要「列区间分布」没变（比如一直是「左 0–8 / 右 8–12」），
 *      这几条横缝就并成**一条行带**，同一列区间里上下叠着的块（右栏的评分、
 *      建议、手法）按 row 顺序在同一格里往下排；
 *   3. 每条行带画成**一张单行表**：单元格 = 列区间，列宽 = colSpan/12 × 版心宽；
 *      **不写行高、绝不用 HeightRule.EXACT、不锁 cantSplit** —— Word 想怎么长高
 *      就怎么长高，文字自然换行，宁可整页变长也绝不裁字；
 *   4. 图片只给宽度（imageFrame 高度给一个「无限大」），按单元格宽等比缩放。
 *
 * 与 0.6.1 网格版的区别就在第 3 步：那里行高被 EXACT 钉死，单元格里的内容一高
 * 就压住下一行；这里是「自然高度」，最多把页面撑长，永远不会重叠。
 */
export interface CanvasFlowParams {
  photo: Photo;
  index: number;
  image: EncodedImage | null;
  settings: ExportSettings;
  /** 版心宽度（cm） */
  contentCm: number;
  /** 版心高度（cm）：行带规划要拿它当上限，否则图会撑破一页 */
  contentHeightCm?: number;
  /** 页头（紧凑章头之类），画在第一条行带上面 */
  heading?: (Paragraph | Table)[];
  /** 这一页要不要另起一页 */
  pageBreakBefore?: boolean;
}

/** 紧凑章头压在同一页顶端时占掉的高度（cm），约等于「图注 + 章名 + 分隔线」 */
const CANVAS_HEADING_CM = 3.6;



/** 画布里的一个块：高度用规划值（不是无限大），cellContent 才会按格子收字、按格子选字号 */
function canvasPlan(id: PhotoBlockId, widthCm: number, heightCm: number, fontPt: number): ItemPlan {
  return {
    item: { id, col: 0, row: 0, colSpan: 1, rowSpan: 1 },
    widthCm,
    heightCm: Math.max(0.8, heightCm),
    fontPt,
    needCm: 0,
    fits: true,
    truncated: false,
    shrunk: false,
  };
}

/**
 * 照片块：高度必须给**规划算出来的值**，不能再给「无限大」。
 * 给了无限大，Word 就按列宽把图铺满，横构图的照片会撑破一页 —— 那正是
 * 「一页只放得下一张图、文字被挤到下一页」的成因。
 */
function imagePlan(widthCm: number, heightCm: number): ItemPlan {
  return {
    item: { id: 'image', col: 0, row: 0, colSpan: 1, rowSpan: 1 },
    widthCm,
    heightCm: Math.max(0.8, heightCm),
    fontPt: 10.5,
    needCm: 0,
    fits: true,
    truncated: false,
    shrunk: false,
  };
}

/** 1pt 空段落：撑住空单元格 / 隔开两张相邻的表（Word 会把相连的两张表并成一张） */
function canvasSpacer(): Paragraph {
  return new Paragraph({
    spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT },
    children: [],
  });
}

/** 分页挂在段落上（坑 #26：单独一个分页段落落在页底会多出一张白纸） */
function canvasBreak(): Paragraph {
  return new Paragraph({
    spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT },
    children: [new PageBreak()],
  });
}

/**
 * 一页照片（画布版，0.8.5 重写）。
 *
 * ★ 这一版的唯一目标：**导出的页面 = 排版台里摆的那张画布**。
 *   geometry 全部由 planCanvasPage 直接算（col/row × colSpan/rowSpan），
 *   这里只负责把它翻译成一张 12 列 × 24 行的固定表格：
 *     - 行高 EXACT（= 版心高 / 行数），所以整张表的高**必然**等于版心高，
 *       不会因为「内容多一点点」被推到下一页（0.8.4 那一版行高 ATLEAST，
 *       每张照片页都溢出一张只印着「拍摄手法」的白纸，20 张照片导出成 40 页）；
 *     - cantSplit：一行不许拆到两页；
 *     - 跨行跨列的格子只在起始行给 TableCell，被上面跨下来的位置不传，
 *       docx 会按列位置自动补 vMerge 续接格；
 *     - 单元格边距：图片格 0，文字格左右各 72twips（≈1.3mm），免得正文
 *       紧贴照片边缘；上下 0，位置才跟画布对得上。
 */
export function buildCanvasFlowSection(params: CanvasFlowParams): (Paragraph | Table)[] {
  const { photo, index, image, settings, contentCm, heading, pageBreakBefore } = params;
  const out: (Paragraph | Table)[] = [];
  const head = heading ?? [];
  // 分页一定要挂在这一页最前面。0.8.5 之前写成「有章头就不加分页」，结果
  // 带紧凑章头的照片页全都不分页，两张照片被塞进同一页（用户原话「乱的被分成了两页」）。
  if (pageBreakBefore) out.push(canvasBreak());
  if (head.length > 0) out.push(...head);

  // 紧凑章头压在同一页顶端，它占掉的高度必须从版心高里扣掉；
  // 不扣的话整张表会比页面高，Word 就把最后一行（往往正是正文或拍摄手法）推到下一页。
  const headingCm = head.length > 0 ? CANVAS_HEADING_CM : 0;
  // 再留 0.6cm 安全余量：Word 的行高按 1/20pt 取整，24 行累计的误差足够把最后一行
  // （往往正是末尾的类别/正文）挤到下一页 —— 那正是「每页后面多一张白纸」的成因。
  const pageHeightCm = Math.max(6, (params.contentHeightCm ?? 24.7) - headingCm - 0.6);

  const aspect =
    image && image.width > 0 && image.height > 0
      ? image.width / image.height
      : photo.width > 0 && photo.height > 0
        ? photo.width / photo.height
        : 3 / 2;

  const plan = planCanvasPage({
    photo,
    settings,
    contentCm,
    contentHeightCm: pageHeightCm,
    aspect,
    index,
  });
  if (plan.cells.length === 0) return out;

  const gridParams: GridSectionParams = {
    photo,
    index,
    image,
    settings: { ...settings, includeScoreDetail: true },
    contentCm,
    contentHeightCm: pageHeightCm,
  };


  const totalTwips = Math.round(contentCm * 567);
  const colTwips = totalTwips / plan.cols;
  const rowTwips = Math.max(80, Math.round((pageHeightCm * 567) / plan.rows));

  // 只在「从这里开始」的行给单元格；跨行格从上方跨下来的位置留空，交给 docx 续接
  const byRow = new Map<number, CanvasCell[]>();
  for (const cell of plan.cells) {
    const row = Math.round(cell.topCm / plan.rowCm);
    const list = byRow.get(row);
    if (list) list.push(cell);
    else byRow.set(row, [cell]);
  }

  const rows: TableRow[] = [];
  // 0.8.5：每一行都必须把自己该占的 12 列**全列出来**。
  // 之前只在「跨行格起始的那一行」放单元格，下面的行留空交给 rowSpan 续接，
  // Word 就会把这些行重新分配列宽 —— 照片被压成半页宽、正文挤在一条窄栏里
  // （用户看到的「雷霆错位」）。现在给被跨行格盖住的列补 verticalMerge: continue 的空格。
  const cover: (CanvasCell | null)[] = new Array<CanvasCell | null>(plan.cols).fill(null);
  const spanOf = (cm: number, unit: number): number => Math.max(1, Math.round(cm / unit));

  const makeCell = (cell: CanvasCell): TableCell => {
    const isImage = cell.id === 'image';
    const colSpan = spanOf(cell.widthCm, plan.colCm);
    const rowSpan = spanOf(cell.heightCm, plan.rowCm);
    const inner = isImage
      ? imagePlan(cell.widthCm, cell.heightCm)
      : canvasPlan(cell.id, cell.widthCm, cell.heightCm, cell.fontPt);
    const children = cellContent(inner, gridParams);
      return new TableCell({
      width: { size: Math.round(colSpan * colTwips), type: WidthType.DXA },
      columnSpan: colSpan > 1 ? colSpan : undefined,
      rowSpan: rowSpan > 1 ? rowSpan : undefined,
      verticalAlign: isImage ? VerticalAlign.CENTER : VerticalAlign.TOP,
      margins: isImage
        ? { top: 0, bottom: 0, left: 0, right: 0 }
        : { top: 0, bottom: 0, left: 72, right: 72 },
      children: children.length > 0 ? children : [canvasSpacer()],
    });
  };

  for (let row = 0; row < plan.rows; row += 1) {
    const started = (byRow.get(row) ?? []).sort((a, b) => a.leftCm - b.leftCm);
    const startAt = new Map<number, CanvasCell>();
    for (const cell of started) startAt.set(spanOf(cell.leftCm, plan.colCm), cell);

    const cells: TableCell[] = [];
    let col = 0;
    while (col < plan.cols) {
      const start = startAt.get(col);
      if (start) {
        const colSpan = spanOf(start.widthCm, plan.colCm);
        const rowSpan = spanOf(start.heightCm, plan.rowCm);
        cells.push(makeCell(start));
        for (let i = 0; i < colSpan && col + i < plan.cols; i += 1) {
          cover[col + i] = rowSpan > 1 ? start : null;
        }
        col += colSpan;
        continue;
      }
      const above = cover[col];
      if (above) {
        const colSpan = spanOf(above.widthCm, plan.colCm);
        // 竖向合并的延续格：宽度必须和起始格一致，否则这一行又会被重排
        cells.push(
          new TableCell({
            width: { size: Math.round(colSpan * colTwips), type: WidthType.DXA },
            columnSpan: colSpan > 1 ? colSpan : undefined,
            verticalMerge: VerticalMergeType.CONTINUE,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            children: [canvasSpacer()],
          }),
        );
        col += colSpan;
        continue;
      }
      // 空白列：给一个占位格，保证这一行仍然覆盖满 12 列
      cells.push(
        new TableCell({
          width: { size: Math.round(colTwips), type: WidthType.DXA },
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
          children: [canvasSpacer()],
        }),
      );
      col += 1;
    }

    rows.push(
      new TableRow({
        cantSplit: true,
        height: { value: rowTwips, rule: HeightRule.EXACT },
        children: cells,
      }),
    );
  }

  out.push(
    new Table({
      layout: TableLayoutType.FIXED,
      width: { size: totalTwips, type: WidthType.DXA },
      // 0.8.5：必须显式给出 12 条的 tblGrid。不写的话 Word 拿第一行（整行合并的标题格）
      // 推网格，整张表被当成 1 列，下面的正文/参数全被挤成一条窄栏 —— 「雷霆错位」的真因。
      columnWidths: Array.from({ length: plan.cols }, () => Math.max(1, Math.round(colTwips))),
      borders: NO_BORDERS,
      rows,
    }),
  );

  return out;
}
