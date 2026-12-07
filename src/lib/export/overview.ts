// src/lib/export/overview.ts
'use client';

import {
  AlignmentType,
  BorderStyle,
  ImageRun,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
  type ITableBordersOptions,
} from 'docx';

import {
  CM_TO_TWIPS,
  WORD_COLORS,
  WORD_FONTS,
  WORD_OVERVIEW,
  WORD_PAGE,
  toDocxColor,
} from '@/config/wordLayout';
import type { Photo } from '@/types/domain';

import { buildRunStyle } from './fonts';
import { fitIntoFrame, type EncodedImage } from './image-encode';
import { pageBreakParagraph, spacerParagraph } from './paragraphs';

/** 总览表格单元格的左右边距（twips），与 TableCell.margins 里的 left/right 一致 */
const OVERVIEW_CELL_MARGIN_TW = 40;

/**
 * 1.0.0.1：总览缩略图用 cover 还是 contain。
 *
 * 开关放在 ExportSettings 上（`overviewCrop`），但 ExportSettings 是共享数据层，
 * 这里用可选读取，老项目 / 老设置里没有这个字段时按 cover 走 —— 正好是
 * 1.0.0 用户抱怨「竖图偏窄」想换成的那个行为，且不改既有设置的默认观感之外的东西。
 */
export function overviewCropMode(settings: unknown): 'cover' | 'contain' {
  const raw = (settings as { overviewCrop?: unknown } | null | undefined)?.overviewCrop;
  return raw === 'contain' ? 'contain' : 'cover';
}

export interface OverviewParams {
  photos: Photo[];
  images: Map<string, EncodedImage>;
  columns: number;
  exportDate: Date;
  /** 正文可用宽度（cm），随纸张与装订线变化 */
  contentWidthCm?: number;
  /** 总览页后面是否分页（后面紧跟章节扉页时不需要） */
  endWithBreak?: boolean;
  /** 每页排几行缩略图 */
  rowsPerPage?: number;
  /** 行间距（pt） */
  rowGapPt?: number;
  /**
   * 缩略图宽度（cm）。0.9.4.1：两列时单元格 8.3cm 宽，原来一律画 4.9cm 的缩略图，
   * 一页四张时下半页空掉近一半。现在由 planOverviewGrid 按列宽反推（最多 8cm），
   * 少数几张照片时缩略图跟着放大，把版面填起来。
   */
  thumbWidthCm?: number;
  /**
   * 标题与第一行缩略图之间的额外留白（cm）。0.8.10：
   * 20 张挤进 4 列 5 行时，图墙离版心底还差 5cm 左右，整页会读成「上面挤、下面空」。
   * 把余量一半分给行距、一半分给顶部留白，图墙就落在版心中段，像一页图版而不是没排完。
   */
  topPadCm?: number;
  /**
   * 要不要印生成日期（0.8.4）。
   * 用户实测：关掉「封面印日期」之后，总览页顶上还挂着「生成于 2026-11-28」，
   * 看起来像单独放出的一页日期 —— 一个开关必须管住所有导出面（封面 / 总览 / PDF / PPT）。
   */
  showDate?: boolean;
  /**
   * 1.0.0.1：缩略图怎么塞进格子。
   *
   *   cover   —— 把缩略图先按格子比例（3:2）从中心裁一刀再画，格子永远是整齐的方阵。
   *              这是默认值。摄影书的总览页是一面「图墙」，读者扫的是节奏和密度，
   *              不是单张细节；宽高比统一才立得住。裁的是四周留白，中心主体必在，
   *              而且 3:2 是绝大多数相机的原生画幅，横图几乎不裁、竖图裁掉上下两头。
   *   contain —— 不裁，整张图缩进格子。竖图会缩成细条、格子高度不变时下方留空，
   *              图墙的节奏会散（这正是 1.0.0 用户抱怨「竖图偏窄」的形态）。
   *              给需要「一张都不能裁」的场合留的后路。
   *
   * 缩略图那份 JPEG 在 exporter 里按这个值编码（cover 才传 3:2），这里只负责把它摆进格子。
   */
  crop?: 'cover' | 'contain';
}

/**
 * 算一个「尽量把所有照片排进一页」的网格。
 * 0.5.4：原来固定 3 列 × 5 行，20 张会溢出到第二页、第二页还只剩 2/3 空白，浪费纸。
 * 0.5.5：不再把剩余空间平摊成超大的行间距 —— 那样 Word / LibreOffice 会把整页撑开，
 * 本来一页能放下的照片被拆成两页，结果比原来更难看。
 */
export function planOverviewGrid(params: {
  count: number;
  contentWidthCm: number;
  contentHeightCm: number;
  minColumns?: number;
  maxColumns?: number;
}): { columns: number; rowsPerPage: number; rowGapPt: number; topPadCm: number; thumbWidthCm: number } {
  const count = Math.max(1, params.count);
  const minColumns = params.minColumns ?? 3;
  const maxColumns = params.maxColumns ?? 6;
  // 顶部标题 + 上下间距约占 1.6cm
  const usableHeight = Math.max(6, params.contentHeightCm - 1.6);
  const baseGapPt = WORD_OVERVIEW.rowGapBeforePt;
  const baseGapCm = (baseGapPt / 28.35) * 0.75;
  // 单元格上下边距 + 图注一行
  const rowChrome = 0.9;
  /**
   * 0.9.4.1：缩略图宽度不再固定 4.9cm，而是按列宽反推（上限 8cm）。
   * 之前选了 3 列、项目只有 4 张时，单元格 5.5cm 宽却只画 4.9cm 的图，
   * 一页图版下半页空掉 48% —— 打印出来像没排完。现在少图就放大图。
   */
  const MAX_THUMB_CM = 8;
  const thumbFor = (columns: number) => {
    const cellWidth = params.contentWidthCm / columns;
    return Math.min(MAX_THUMB_CM, Math.max(2, cellWidth - 0.3));
  };

  /**
   * 0.8.10：把「装得下」之后剩下的高度用起来，而不是全堆在页底。
   *   · 一部分加进行距（每处最多 +1.4cm，再多就散了）
   *   · 其余做顶部留白（上限 7cm），让图墙落在版心中段
   */
  const fill = (columns: number) => {
    const thumbWidth = thumbFor(columns);
    const thumbHeight = thumbWidth / WORD_OVERVIEW.thumbAspect;
    const rowHeight = thumbHeight + rowChrome;
    const rowsNeeded = Math.ceil(count / columns);
    const natural = rowsNeeded * rowHeight + Math.max(0, rowsNeeded - 1) * baseGapCm;
    return { columns, rowsNeeded, natural, rowHeight, thumbWidth };
  };

  /**
   * 0.9.4.1：不再「第一个装得下的列数就收工」。
   * 4 张照片按 3 列排是 3+1 两行，图小、下面空一截；按 2 列排是 2×2，图大、版面填得满。
   * 现在把所有能装下的列数都算一遍，取图版占高最大的那个（也就是留白最少的），
   * 但用户选的列数是「偏好」：只有少列能明显填得更满（多 15% 以上）才降下去，
   * 免得用户写了 3 列、多一列都不肯用的情况被硬改成 2 列。
   */
  const fitting: ReturnType<typeof fill>[] = [];
  for (let columns = 2; columns <= maxColumns; columns += 1) {
    const plan = fill(columns);
    if (plan.natural <= usableHeight) fitting.push(plan);
  }

  if (fitting.length > 0) {
    const preferred = fitting.filter((plan) => plan.columns >= minColumns);
    const best = (list: ReturnType<typeof fill>[]) =>
      list.reduce((winner, plan) => (plan.natural > winner.natural ? plan : winner));
    const base = preferred.length > 0 ? best(preferred) : best(fitting);
    const roomier = best(fitting);
    // 少列能多填 15% 以上才覆盖用户选的列数
    const plan = roomier.natural > base.natural * 1.15 ? roomier : base;

    const slack = Math.max(0, usableHeight - plan.natural);
    const gapCount = Math.max(0, plan.rowsNeeded - 1);
    const gapExtraCm = gapCount > 0 ? Math.min(slack * 0.4, 1.4 * gapCount) : 0;
    const topPadCm = Math.min((slack - gapExtraCm) * 0.5, 7);
    const rowGapPt = baseGapPt + (gapCount > 0 ? (gapExtraCm / gapCount / 0.75) * 28.35 : 0);

    return {
      columns: plan.columns,
      rowsPerPage: plan.rowsNeeded,
      rowGapPt,
      topPadCm: Math.round(topPadCm * 100) / 100,
      thumbWidthCm: plan.thumbWidth,
    };
  }

  const columns = maxColumns;
  const plan = fill(columns);
  return {
    columns,
    rowsPerPage: Math.max(2, Math.floor(usableHeight / (plan.rowHeight + baseGapCm))),
    rowGapPt: baseGapPt,
    topPadCm: 0,
    thumbWidthCm: plan.thumbWidth,
  };
}

const ellipsis = (text: string, max: number): string =>
  text.length > max ? text.slice(0, max) + '…' : text;

const pad2 = (n: number): string => String(n).padStart(2, '0');

const noBorders: ITableBordersOptions = {
  top: { style: BorderStyle.NONE, size: 0, color: 'auto' },
  bottom: { style: BorderStyle.NONE, size: 0, color: 'auto' },
  left: { style: BorderStyle.NONE, size: 0, color: 'auto' },
  right: { style: BorderStyle.NONE, size: 0, color: 'auto' },
  insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'auto' },
  insideVertical: { style: BorderStyle.NONE, size: 0, color: 'auto' },
};

/**
 * 总览图版（缩略图方阵）。
 *
 * 历史（重要，别再踩回去）：
 *  · 0.5.4 早期用「Table + 精确行高」→ LibreOffice / WPS 直接把整张表丢掉，总览页只剩标题；
 *  · 改成「每行一个段落 + 制表位 + 内联图片」→ Word 能对，但 LibreOffice 里同一段落内的
 *    多张内联图不会推进行高，四列图会上下互相压住（实测 20 张糊成一片）。
 *  · 0.5.5 定稿：无边框表格 + 固定列宽 + **不设行高**（含精确行高才会被丢），
 *    每格一张图 + 一行图注。Word / LibreOffice / WPS 三边都稳定。
 */
export function buildOverviewSection(params: OverviewParams): (Paragraph | Table)[] {
  const { photos, images, columns, exportDate } = params;
  const contentCm = params.contentWidthCm ?? WORD_PAGE.contentWidthCm;
  const blocks: (Paragraph | Table)[] = [];

  const dateText =
    exportDate.getFullYear() + '-' + pad2(exportDate.getMonth() + 1) + '-' + pad2(exportDate.getDate());

  // 0.8.4：日期跟「封面印日期」共用一个开关；关掉后只留张数。
  const metaText = params.showDate === false ? '共 ' + photos.length + ' 张' : '共 ' + photos.length + ' 张 · 生成于 ' + dateText;

  blocks.push(
    new Paragraph({
      spacing: { before: 0, after: 160, line: 288, lineRule: 'auto' },
      children: [
        new TextRun({
          ...buildRunStyle(WORD_FONTS.overviewTitle, { color: toDocxColor(WORD_COLORS.nearBlack) }),
          text: '总览　',
        }),
        new TextRun({
          ...buildRunStyle(WORD_FONTS.overviewMeta, { color: toDocxColor(WORD_COLORS.lightGray) }),
          text: metaText,
        }),
      ],
    }),
  );

  const rowsPerPage = params.rowsPerPage ?? WORD_OVERVIEW.rowsPerPage;
  const perPage = columns * rowsPerPage;
  const cellTwips = Math.floor(CM_TO_TWIPS(contentCm) / columns);
  const cellWidthCm = contentCm / columns;
  const wantedThumbCm = params.thumbWidthCm ?? WORD_OVERVIEW.thumbWidthCm;
  /**
   * 1.0.0.1（总览缩略图）：两种塞法，由 params.crop 决定，默认 cover。
   *
   * 缩略图那份 JPEG 在 exporter / pdf 里就按同样的口径编码：
   *   cover   —— 编码时传 3:2，从原图中心裁一块 3:2 再缩（`encodeImageForDocx` 的 aspect 参数）。
   *              这里画框也按 3:2 给，图正好铺满格子，图墙是一面齐整的方阵。
   *   contain —— 编码时不裁，保留原画幅。这里画框仍给 3:2 的格子，
   *              由 fitIntoFrame 等比内缩 → 竖图会缩成细条、上下留空。
   *              给「一张都不能裁」的场合用；代价是图墙节奏会散。
   *
   * 之前这里把两个数都算成「比格子窄 0.3cm」，格子 8.3cm 时图只有 8.0cm，
   * 再加单元格左右各 40 twips 边距，视觉上每格都缩了一圈。现在画框取格子内宽，
   * 行距才真的由 rowGapPt 控制。
   */
  // 单元格左右各 40 twips（见下面 TableCell.margins），换算成 cm 后从格子宽里扣掉
  const cellInnerCm = Math.max(2, cellWidthCm - (2 * OVERVIEW_CELL_MARGIN_TW * 2.54) / 1440);
  const thumbWidthCm = Math.min(Math.max(wantedThumbCm, 2), cellInnerCm);
  // 高度跟着宽度走（3:2），否则放大宽度会把图拉变形
  const thumbHeightCm = thumbWidthCm / WORD_OVERVIEW.thumbAspect;

  for (let start = 0; start < photos.length; start += perPage) {
    if (start > 0) blocks.push(pageBreakParagraph());
    // 0.8.10：首页给图墙一点顶部留白，让整页重心下移（由 planOverviewGrid 按余量算出来）
    else if ((params.topPadCm ?? 0) > 0.05) blocks.push(spacerParagraph(params.topPadCm as number));

    const chunk = photos.slice(start, start + perPage);
    const rows: TableRow[] = [];

    for (let r = 0; r * columns < chunk.length; r += 1) {
      const cells: TableCell[] = [];

      for (let c = 0; c < columns; c += 1) {
        const photo = chunk[r * columns + c];
        const children: Paragraph[] = [];

        if (photo) {
          const image = images.get(photo.id);
          if (image) {
            const size = fitIntoFrame(image, {
              widthCm: thumbWidthCm,
              heightCm: thumbHeightCm,
            });
            children.push(
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 0, after: 40, line: 240, lineRule: 'auto' },
                children: [
                  new ImageRun({
                    type: 'jpg',
                    data: image.data,
                    transformation: { width: size.widthPx, height: size.heightPx },
                  }),
                ],
              }),
            );
          }

          const title = photo.analysis?.title ?? photo.fileName;
          // 0.8.4：不再印「01 · 」这种张数编号 —— 用户明确说不需要，书里也不靠编号索引
          void r;
          void c;
          children.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 0, after: ((params.rowGapPt ?? WORD_OVERVIEW.rowGapBeforePt) * 20) / 2, line: 240, lineRule: 'auto' },
              children: [
                new TextRun({
                  ...buildRunStyle(WORD_FONTS.caption, { color: toDocxColor(WORD_COLORS.midGray) }),
                  text: ellipsis(title, WORD_OVERVIEW.captionMaxChars),
                }),
              ],
            }),
          );
        }

        if (children.length === 0) {
          children.push(new Paragraph({ children: [new TextRun({ text: '' })] }));
        }

        cells.push(
          new TableCell({
            width: { size: cellTwips, type: WidthType.DXA },
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 60, bottom: 60, left: 40, right: 40 },
            children,
          }),
        );
      }

      rows.push(new TableRow({ cantSplit: true, children: cells }));
    }

    blocks.push(
      new Table({
        layout: TableLayoutType.FIXED,
        width: { size: cellTwips * columns, type: WidthType.DXA },
        borders: noBorders,
        rows,
      }),
    );
  }

  if (params.endWithBreak !== false) blocks.push(pageBreakParagraph());
  return blocks;
}
