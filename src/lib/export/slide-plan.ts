// src/lib/export/slide-plan.ts
// 0.8.8：把「书的一页」换算成幻灯片上的位置。
//
// 为什么不是另做一套 PPT 排版：
// 用户在排版台上摆的是 12×24 的积木格子，PPT 想要的是英寸坐标。
// 中间这层就是纯算术 —— 格子按比例缩放到画幅里，块的取舍交给同一个
// `planCanvasPage()`（PDF 用的那个），于是「排版台上怎么摆，PPT 就怎么排」。
//
// 不做的事：不裁字、不猜高度。文字高度由 canvas.ts 用 text-measure 真量，
// 放不下就按同一张价目表让位。

import { planCanvasPage } from './canvas';
import type { EditionId } from './edition';
import { GRID_COLS, type PageLayout } from './layout';
import type { ExportSettings, Photo } from '@/types/domain';

/** 幻灯片画幅（英寸） */
export interface SlideFrame {
  w: number;
  h: number;
  /** 四边留白（英寸） */
  margin: number;
}

export interface SlidePlanInput {
  photo: Photo;
  index: number;
  layout: PageLayout;
  settings: ExportSettings;
  slide: SlideFrame;
  edition: EditionId;
  /** 正文与信息层的相对字号 */
  scale: number;
  /** 照片最大高度占比 */
  photoRatio: number;
}

export interface SlideBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontPt: number;
  inline?: boolean;
}

export interface SlidePlan {
  boxes: SlideBox[];
  dropped: string[];
  /** 内容总高（英寸） */
  contentH: number;
  image?: SlideBox;
}

const CM_PER_IN = 2.54;

/**
 * 字号换算：纸上 9pt 的正文，投到幻灯片上要多少 pt。
 *
 * 一页 A4 的版心约 16.6cm 宽，16:9 幻灯片的版心约 31.3cm —— 幻灯片比纸宽近两倍，
 * 同样的字号会显得像注释。按宽度比例放大（略收一点，避免一页塞不下反而被缩回去），
 * 于是「排版台上定好的层级关系」在投影上是同一个观感。
 */
const SLIDE_PT_SCALE = 1.85;

/** 标题最多放大到多少 pt（再大就不像作品名，像海报） */
const SLIDE_TITLE_MAX_PT = 34;

const EDITION_HEADLINE: Record<EditionId, number> = {
  photobook: 26,
  gallery: 30,
  zine: 22,
  archive: 20,
  contact: 18,
};

/** 版心（英寸）：幻灯片减去留白 */
export function slideContentArea(slide: SlideFrame): { w: number; h: number } {
  return { w: slide.w - slide.margin * 2, h: slide.h - slide.margin * 2 };
}

/** 把版心按比例切成 12×24 的格子，让纸上的相对位置在幻灯片上一致 */
export function slideGrid(layout: PageLayout, slide: SlideFrame): { cols: number; rows: number; cell: { w: number; h: number } } {
  const content = slideContentArea(slide);
  const cols = layout.cols || GRID_COLS;
  const rows = layout.rows || 24;
  return { cols, rows, cell: { w: content.w / cols, h: content.h / rows } };
}

/**
 * 一页照片的幻灯片摆法。
 *
 * 画布是 12 列 × 24 行：横竖都按版心等比缩放，于是格子仍是矩形、
 * 块与块的相对位置和留白比例跟纸上一致。
 */
export function planSlide(input: SlidePlanInput): SlidePlan {
  const { slide, layout } = input;
  const content = slideContentArea(slide);
  const aspect = defaultAspect(input.photo);

  // 布局从 settings.grid 读（planCanvasPage 内部走 resolveLayout），
  // 所以这里把幻灯片自己的那套格子塞进去 —— 同一套规划逻辑，不同的画幅。
  //
  // include* 一律强制打开：这一份格子是用户在「排版台 · PPT」里亲手摆的，
  // 摆上去就等于要它；如果还拿老设置里的 includeStory/includeTechnique 再筛一遍，
  // 排版台上明明有的块会在导出时被静默吞掉（Word 那边为同一个坑已经踩过一次）。
  const planSettings: ExportSettings = {
    ...input.settings,
    useGrid: true,
    useCanvas: true,
    includeStory: true,
    includeTechnique: true,
    includeTags: true,
    includeMood: true,
    includeAlt: true,
    includeScoreDetail: true,
    captionUnderImage: true,
    grid: { cols: layout.cols, rows: layout.rows, items: layout.items },
  };

  const plan = planCanvasPage({
    photo: input.photo,
    settings: planSettings,
    contentCm: content.w * CM_PER_IN,
    contentHeightCm: content.h * CM_PER_IN,
    aspect,
    index: input.index,
  });

  const base = plan.cells.map((cell) => ({
    id: cell.id as string,
    x: slide.margin + cell.leftCm / CM_PER_IN,
    y: slide.margin + cell.topCm / CM_PER_IN,
    w: cell.widthCm / CM_PER_IN,
    h: cell.heightCm / CM_PER_IN,
    fontPt: Math.round(cell.fontPt * SLIDE_PT_SCALE * 10) / 10,
    inline: cell.inline,
  }));

  // 照片「填满自己的格子」。
  //
  // 纸上排的是「按原比例放进去、不裁」，所以 3:2 的图在 9×9 的方格里会只占上半截，
  // 下半截全是白 —— 投影出来就是半成品。幻灯片是看画面不是看纸样，所以这里改成
  // 「格子就是取景框」：把 image 块撑到画布上给它划的那个矩形，导出时按这个比例
  // 中心裁切（encodeImageForDocx 的 aspect 参数），左右对齐、上下一刀切平。
  const image = base.find((b) => b.id === 'image');
  const imageItem = layout.items.find((item) => item.id === 'image');
  if (image && imageItem) {
    const colCm = (content.w * CM_PER_IN) / Math.max(1, layout.cols);
    const rowCm = (content.h * CM_PER_IN) / Math.max(1, layout.rows);
    const frameW = (imageItem.colSpan * colCm - 0.36) / CM_PER_IN;
    const frameH = (imageItem.rowSpan * rowCm - 0.36) / CM_PER_IN;
    const right = layout.items
      .filter((item) => item.id !== 'image' && item.col >= imageItem.col + imageItem.colSpan)
      .map((item) => slide.margin + (item.col * colCm) / CM_PER_IN);
    const limitW = right.length ? Math.min(...right) - 0.06 - image.x : content.w - (image.x - slide.margin);
    image.w = Math.min(frameW, limitW);
    image.h = frameH;
  }

  const titleBox = base.find((b) => b.id === 'title');
  if (titleBox) {
    titleBox.fontPt = Math.min(
      Math.max(titleBox.fontPt, EDITION_HEADLINE[input.edition]),
      SLIDE_TITLE_MAX_PT,
    );
  }

  return {
    boxes: base,
    dropped: plan.dropped as string[],
    contentH: plan.cells.length
      ? Math.max(...plan.cells.map((c) => c.topCm + c.heightCm)) / CM_PER_IN
      : 0,
    image,
  };
}

/** 没有分析结果时按 3:2 估 —— 与导出图像编码的默认比例一致 */
function defaultAspect(photo: Photo): number {
  const w = photo.width ?? 0;
  const h = photo.height ?? 0;
  if (w > 0 && h > 0) return w / h;
  return 1.5;
}
