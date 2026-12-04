// src/lib/export/canvas.ts
//
// 0.8.4：让导出的页面跟「排版台」里摆的一模一样。
// 0.8.5：横向照抄画布，纵向按内容压实（不再让画布的 24 行等分成「空格子」）。
//
// 排版台存下来的是一张 12 列 × 24 行的画布，每个块占一块矩形（col/row/colSpan/rowSpan）。
//
// 0.8.4 直接把「行高 = 版心高 / 24」算出来，块就落在自己的格子里 —— 位置对了，但画布里
// 一个「正文格」常有 6 行高、正文只有一行，导出来就是一大片空白；参数块又落在 row17，
// 于是正文和参数之间空出一个大洞。用户看到的「排版很杂乱 / 很多空白」就是这些洞。
//
// 0.8.5 的做法：
//   横向 —— 完全照抄画布（列位置、列宽、谁和谁并排，一个都不动，这是用户亲手摆的）；
//   纵向 —— 每一列各自往下流（skyline）：块按画布的先后顺序，落在「这一列的底」与
//           「这一行所有列的最低点」取大的那个位置。左边正文下面紧接着就是参数，
//           右边评分下面接着标签/氛围，中间不再留洞，并排关系依然保留。
//
// 装不下时按「先缩图 → 再按 DROP_ORDER 让块 → 最后降字号」收拾，绝不搬到别的页。

import type { ExportSettings, Photo, PhotoAnalysis } from '@/types/domain';
import { formatCamera, formatExifLine } from '@/lib/image/exif';
import type { PhotoBlockId } from '@/lib/export/blocks';
import { blockNeedCm, resolveLayout } from './layout';
import { blockHasContent } from './bands';
import { bodyFontOption } from './bookStyle';
import { tidyParam } from './params';
import { PT_TO_MM, makeFont, measureHeightMm, normalizeText, singleLineWidthMm } from './text-measure';

/** 一个块在页面上的精确矩形（cm） */
export interface CanvasCell {
  id: PhotoBlockId;
  /** 左上角（相对版心，cm） */
  leftCm: number;
  topCm: number;
  widthCm: number;
  heightCm: number;
  /** 文字块算出来的字号（图片为 0） */
  fontPt: number;
  /** 该字号下这块文字需要的高度（cm） */
  needCm: number;
  /** 这格内容只有一行：标签与内容同排（PDF 侧用这个标记，别再用高度猜） */
  inline?: boolean;
}

export interface CanvasPlan {
  cols: number;
  rows: number;
  colCm: number;
  rowCm: number;
  cells: CanvasCell[];
  /** 顶部留白（cm），已算进 cells 的 topCm 里，这里只是给调用方看 */
  topPadCm: number;
  /** 为了塞进一页而被省掉的块 */
  dropped: PhotoBlockId[];
  /** 最终照片画多高（cm），没有照片为 0 */
  imageHeightCm: number;
}

/** 字号阶梯：从常规往下收，只为了让一页装得下 */
export const FONT_LADDER = [10.5, 9.5, 9, 8.5];

/** 块与块之间的基础间距（cm） */
const GAP_BASE_CM = 0.5;
/** 与照片相邻的块收得更紧一些（标题→图、图→正文） */
const GAP_NEAR_IMAGE_CM = 0.32;
/** 并排两栏之间的间隙（cm）。0.8.10：photo-layout.ts 按列重排时沿用同一个值 */
export const CELL_GAP_CM = 0.36;
/** 标签条高度（cm）：.glabel 的 6.4pt + 下边距 + 发丝线 */
const LABEL_ROOM_CM = 0.5;
/** 文字块左右余量（cm），与 pdf-grid 的 boxW 口径一致 */
const BOX_INSET_X_CM = 0.16;
/** 单行格标签占的宽度（cm） */
const INLINE_LABEL_CM = 1.15;
/**
 * 文字格的高度的安全余量（cm）。
 *
 * 渲染端拿 heightCm 减去内边距再用 fitText 取整行数：正好两行的高度减完只剩 1.9 行，
 * 取整成一行，剩下的字被换成「…」。多给 1.8mm，取整就吃掉这一丝、不会吃掉一整行。
 */
const TEXT_SLACK_CM = 0.18;
/** 照片高度最多收到自然高度的这个比例 */
const IMAGE_RATIOS = [1, 0.94, 0.88, 0.8, 0.72, 0.62, 0.52];
/** 装不下时按这个顺序让块（照片、标题、正文最后才动） */
const DROP_ORDER: PhotoBlockId[] = [
  'alt',
  'exif',
  'mood',
  'tags',
  'category',
  'params',
  'advice',
  'score',
  'technique',
];
/**
 * 让掉每一块的代价（与「掉一档字号 2.5 分、照片缩 6% 约 1.2 分」同一个价目表）。
 * 附注类的便宜（少印一段注释读者未必察觉），正文相关的一律贵到宁可缩照片。
 */
const DROP_COST: Partial<Record<PhotoBlockId, number>> = {
  alt: 1,
  exif: 1.1,
  mood: 1.2,
  tags: 1.6,
  category: 2,
  params: 2.6,
  advice: 3,
  score: 3.6,
  technique: 4.2,
};

export interface CanvasPlanInput {
  photo: Photo;
  settings: ExportSettings;
  /** 版心宽 / 版心高（cm） */
  contentCm: number;
  contentHeightCm: number;
  /** 这一页顶端已经压着章头时要让出的高度（cm） */
  reservedCm?: number;
  /** 照片画幅比（宽 / 高） */
  aspect: number;
  /** 第几张（图注/序号测量要用），从 1 起 */
  index?: number;
}

interface Rect {
  id: PhotoBlockId;
  col: number;
  span: number;
  widthCm: number;
  heightCm: number;
  fontPt: number;
  needCm: number;
  inline: boolean;
  topCm: number;
}

/**
 * 把「排版台画布」翻译成这一页的精确位置。
 *
 * 横向照抄画布；纵向按列各自往下流（见文件头注释）。
 */
export function planCanvasPage(input: CanvasPlanInput): CanvasPlan {
  const layout = resolveLayout(input.settings);
  const cols = Math.max(1, layout.cols);
  const rows = Math.max(1, layout.rows);
  const reserved = Math.max(0, input.reservedCm ?? 0);
  const usableHeight = Math.max(4, input.contentHeightCm - reserved);
  const colCm = input.contentCm / cols;

  const hasTitle =
    Boolean(input.photo.analysis?.title?.trim()) &&
    layout.items.some((item) => item.id === 'title');

  // 序号块用户明确不要；标题已经印在图上时图注不再重复印
  const removed = new Set<PhotoBlockId>(['index']);
  if (hasTitle) removed.add('caption');

  const candidates = layout.items
    .filter((item, i, all) => {
      if (removed.has(item.id)) return false;
      if (all.findIndex((it) => it.id === item.id) !== i) return false;
      return blockHasContent(item.id, input.photo, input.settings);
    })
    // 画布上「从上到下、从左到右」的先后顺序，就是打包顺序
    .slice()
    .sort((a, b) => a.row - b.row || a.col - b.col);

  const active = new Set<PhotoBlockId>(candidates.map((item) => item.id));
  const dropped: PhotoBlockId[] = [];
  let rects: Rect[] = [];
  let packedBottom = 0;

  // 0.8.5：把「让块 / 降字号 / 缩照片」放在同一张价目表里排，一次挑最便宜的组合。
  //
  // 以前是「先把字号和照片试遍、实在不行才让块」，于是照片被砍到七成才想起可以不要
  // 「无障碍」—— 画面里照片小、旁边还挂着一堆边角料。现在的价目：
  //   附注类（无障碍 / EXIF / 氛围）比缩照片便宜 → 宁可先少印一段注释；
  //   标签 / 类别 / 参数 / 建议 / 评分 / 拍摄手法 比缩照片贵 → 宁可照片小一点也要留着；
  //   掉字号排在中间，一档 2.5 分。
  const combos: { dropCount: number; pt: number; ratio: number; cost: number }[] = [];
  for (let dropCount = 0; dropCount <= DROP_ORDER.length; dropCount += 1) {
    let dropCost = 0;
    for (let i = 0; i < dropCount; i += 1) dropCost += DROP_COST[DROP_ORDER[i]!] ?? 3;
    FONT_LADDER.forEach((pt, fi) => {
      for (const ratio of IMAGE_RATIOS) {
        combos.push({ dropCount, pt, ratio, cost: dropCost + fi * 2.5 + (1 - ratio) * 20 });
      }
    });
  }
  combos.sort((a, b) => a.cost - b.cost);

  for (const combo of combos) {
    const gone = new Set<PhotoBlockId>(DROP_ORDER.slice(0, combo.dropCount));
    const items = candidates.filter((item) => !gone.has(item.id));
    if (items.length === 0) continue;
    const packed = pack({
      items,
      fontPt: combo.pt,
      cols,
      colCm,
      photo: input.photo,
      settings: input.settings,
      index: input.index ?? 1,
      aspect: input.aspect > 0 ? input.aspect : 3 / 2,
      imageRatio: combo.ratio,
      limitCm: usableHeight,
    });
    if (packed.bottomCm <= usableHeight + 0.02) {
      rects = packed.rects;
      packedBottom = packed.bottomCm;
      for (const id of DROP_ORDER.slice(0, combo.dropCount)) {
        if (active.has(id)) {
          active.delete(id);
          dropped.push(id);
        }
      }
      break;
    }
  }

  // 极端情况（正文长得离谱，让到没得让还装不下）：用最小字号尽力排，
  // 多出来的高度交给 PDF 侧的整句缩短，绝不能返回一个空页。
  if (rects.length === 0) {
    const items = candidates.filter((item) => active.has(item.id));
    const fallback = pack({
      items,
      fontPt: FONT_LADDER[FONT_LADDER.length - 1],
      cols,
      colCm,
      photo: input.photo,
      settings: input.settings,
      index: input.index ?? 1,
      aspect: input.aspect > 0 ? input.aspect : 3 / 2,
      imageRatio: IMAGE_RATIOS[IMAGE_RATIOS.length - 1],
      limitCm: Number.POSITIVE_INFINITY,
    });
    rects = fallback.rects;
    packedBottom = fallback.bottomCm;
  }

  // 富余高度：往上顶一点（看起来更像「排满一页」而不是「浮在页顶」），但不居中到底
  const slack = Math.max(0, usableHeight - packedBottom);
  const topPadCm = Math.min(slack * 0.45, 3.2);

  const cells: CanvasCell[] = rects.map((rect) => ({
    id: rect.id,
    leftCm: rect.col * colCm,
    topCm: rect.topCm + topPadCm,
    widthCm: rect.widthCm,
    heightCm: rect.heightCm,
    fontPt: rect.fontPt,
    needCm: rect.needCm,
    inline: rect.inline,
  }));

  const imageCell = cells.find((cell) => cell.id === 'image');

  return {
    cols,
    rows,
    colCm,
    rowCm: usableHeight / rows,
    cells,
    topPadCm,
    dropped,
    imageHeightCm: imageCell?.heightCm ?? 0,
  };
}

interface PackInput {
  items: ReturnType<typeof resolveLayout>['items'];
  fontPt: number;
  cols: number;
  colCm: number;
  photo: Photo;
  settings: ExportSettings;
  index: number;
  aspect: number;
  imageRatio: number;
  limitCm: number;
}

/**
 * 按列往下流（skyline）。返回这一页所有块的矩形与内容底边。
 *
 * 一个块落在哪儿 = max(它这几列的底, 同一行更左的那些块刚画完的底)。
 * 后者是必须的：正文和评分并排时，评分比正文高，右边后面的块不能被拉到左边来。
 */
function pack(input: PackInput): { rects: Rect[]; bottomCm: number } {
  const colBottom: number[] = new Array(input.cols).fill(0);
  const rects: Rect[] = [];
  let bottomCm = 0;
  let imageBottom = 0;

  for (const item of input.items) {
    const col = Math.max(0, Math.min(item.col, input.cols - 1));
    const span = Math.max(1, Math.min(item.colSpan, input.cols - col));
    const widthCm = Math.max(1.4, span * input.colCm - CELL_GAP_CM);

    let heightCm: number;
    let needCm: number;
    let inline = false;
    const fontPt = input.fontPt;

    if (item.id === 'image') {
      const naturalH = widthCm / (input.aspect > 0 ? input.aspect : 3 / 2);
      heightCm = Math.max(2.4, naturalH * input.imageRatio);
      needCm = heightCm;
    } else {
      const measured = measureCell({
        id: item.id,
        widthCm,
        fontPt: input.fontPt,
        photo: input.photo,
        settings: input.settings,
        index: input.index,
      });
      heightCm = measured.heightCm;
      needCm = measured.needCm;
      inline = measured.inline;
    }

    // 这一列的底 + 与上一块的间距（挨着照片的收得更紧）
    const columnBottom = Math.max(...colBottom.slice(col, col + span));
    const gap = columnBottom === 0 ? 0 : item.id === 'image' || imageBottom === columnBottom ? GAP_NEAR_IMAGE_CM : GAP_BASE_CM;
    const topCm = columnBottom === 0 ? 0 : columnBottom + gap;

    rects.push({ id: item.id, col, span, widthCm, heightCm, fontPt, needCm, inline, topCm });

    for (let c = col; c < col + span; c += 1) colBottom[c] = topCm + heightCm;
    if (item.id === 'image') imageBottom = topCm + heightCm;
    bottomCm = Math.max(bottomCm, topCm + heightCm);

    // 已经超出一页：不用再排了（调用方会缩图/让块重来）
    if (bottomCm > input.limitCm + 0.02) return { rects, bottomCm };
  }

  return { rects, bottomCm };
}

/**
 * 量一格文字要占多高（含标签条）。
 *
 * 一行放得下时用「标签与内容同排」（inline）：标签占宽度、不占高度，
 * 否则画布里那些只有一行高的格子会被标签挤掉半行、末行被裁（0.8.4 的 clipped）。
 *
 * 0.8.10：改成 export，photo-layout.ts（PDF 照片页的自适应重排）也要用同一把尺子量
 * 每一块的渲染高度 —— 量高度的算法只许有一份，否则「量的」和「画的」迟早对不上。
 */
export function measureCell(input: {
  id: PhotoBlockId;
  widthCm: number;
  fontPt: number;
  photo: Photo;
  settings: ExportSettings;
  index: number;
}): { heightCm: number; needCm: number; inline: boolean } {
  const labelled = input.id !== 'image';
  const stackedWidth = Math.max(1, input.widthCm - BOX_INSET_X_CM);
  const coarse = blockNeedCm({
    id: input.id,
    widthCm: stackedWidth,
    photo: input.photo,
    settings: input.settings,
    fontPt: input.fontPt,
    index: input.index,
  });
  // 按字符宽度粗估（blockNeedCm）与真实换行（text-measure）是两套算法，粗估少算一行，
  // 导出时那一段就会被「…」截断（用户看到「被裁掉了」）。排版量高度必须用真实换行，
  // 两套都算，取大的那个 —— 宁可多留半行，也不许把字截掉。
  const refined = refinedNeedCm(input, stackedWidth);
  // 表格类（参数胶囊 / 拍摄手法 / 标签 / 评分）的粗估偏差最大：粗估按「一粒一行」算，
  // 实际会并排，估出来能是真实的两三倍 —— 格子比内容高，导出就是一块空白。
  // 这类块只认真实测量（量为 0 才退回粗估）。
  const measurable =
    input.id === 'params' || input.id === 'technique' || input.id === 'tags' || input.id === 'score';
  const needStacked = measurable ? (refined > 0 ? refined : coarse) : Math.max(coarse, refined);

  if (labelled && needStacked + LABEL_ROOM_CM < 1.5) {
    const inlineWidth = Math.max(1, input.widthCm - INLINE_LABEL_CM);
    const needInline = Math.max(
      blockNeedCm({
        id: input.id,
        widthCm: inlineWidth,
        photo: input.photo,
        settings: input.settings,
        fontPt: input.fontPt,
        index: input.index,
      }),
      // 同排时可用宽度更窄（标签占了宽度），真实换行要按这个宽度再量一次
      refinedNeedCm(input, inlineWidth),
    );
    return {
      // 同排格也要留一点余量：heightCm 正好等于两行时，渲染端减掉内边距后只剩 1.9 行，
      // 取整成一行、后头补省略号 —— 这就是「正文被截掉」的来源。
      heightCm: Math.max(0.6, needInline + TEXT_SLACK_CM),
      needCm: needInline + TEXT_SLACK_CM,
      inline: true,
    };
  }

  return {
    heightCm: needStacked + (labelled ? LABEL_ROOM_CM : 0) + TEXT_SLACK_CM,
    needCm: needStacked + TEXT_SLACK_CM,
    inline: false,
  };
}

/**
 * 用真实换行引擎（text-measure，和浏览器同一套字宽）量这一段要占多高。
 *
 * 只处理「整段就是一段文字」的块（正文 / 氛围 / 无障碍 / 类别 / 图注）；
 * 表格类（评分、参数、拍摄手法、建议、标签）本身按行排版，沿用 blockNeedCm。
 * 参数与渲染保持一致：行距比例、首行缩进、字号都取 pdf-grid 里同一组值。
 */
function refinedNeedCm(
  input: { id: PhotoBlockId; fontPt: number; photo: Photo; settings: ExportSettings },
  widthCm: number,
): number {
  const family = bodyFontOption(input.settings.bodyFont).css;
  // 比渲染端窄 2.2mm 再量：渲染端的断行还受标点挤压、两端对齐影响，按真实宽度量的
  // 结果常常「正好两行」，落到浏览器里就变三行、末行被吃掉。量窄一点多留行，绝不截字。
  const widthMm = Math.max(6, widthCm * 10 - 2.2);
  const pt = input.fontPt;

  const measure = (raw: string, ratio: number, indentEm = 0): number => {
    const text = normalizeText(raw);
    if (!text) return 0;
    const font = makeFont(family, pt, pt * ratio);
    return measureHeightMm(text, widthMm, font, indentEm > 0 ? { firstIndentEm: indentEm } : {}) / 10;
  };

  // 0.8.7：EXIF 行带相机型号（「Xiaomi 14 Ultra/24031PN0DC · 1/60 · f/2.8 · ISO 800」），
  // 窄格里会折到三四行。原来直接走 blockNeedCm 的固定高度，超出的部分被裁掉
  // （realActual 审计 clipped=3）。放在 analysis 检查之前 —— 没有 AI 分析时 EXIF 照样要印。
  if (input.id === 'exif') {
    const exif = input.photo.exif;
    if (!exif) return 0;
    const stamp = exif.takenAt
      ? new Date(exif.takenAt).toLocaleString('zh-CN', { hour12: false })
      : '';
    const text = [formatCamera(exif), formatExifLine(exif), stamp].filter(Boolean).join(' ·　');
    return measure(text, 1.5);
  }

  const a = input.photo.status === 'success' ? input.photo.analysis : undefined;
  if (!a) return 0;

  switch (input.id) {
    case 'story':
      return measure(a.story ?? '', 1.65, 2);
    case 'mood':
      return measure(a.mood ?? '', 1.5);
    case 'alt':
      return measure(a.alt ?? '', 1.5);
    case 'category': {
      const category = a.tags?.[0]?.trim() || a.mood?.trim() || '';
      return category ? measure(`类别：${category}`, 1.5) : 0;
    }
    case 'params':
      return chipsNeedCm(a, pt, widthMm, family);

    case 'technique':
      return techniqueNeedCm(a, pt, widthMm, family);
    case 'tags':
      return tagsNeedCm(a, pt, widthMm, family);
    case 'score':
      return scoreNeedCm(a, pt, widthCm);
    default:
      return 0;
  }
}

/** 参数胶囊：按 pdf-grid 的 chipsHtml 同一套尺寸算行数（一行胶囊 + 行间隙） */
function chipsNeedCm(a: PhotoAnalysis, pt: number, widthMm: number, family: string): number {
  const params = a.params;
  if (!params) return 0;
  const font = makeFont(family, pt, pt * 1.35);
  const chipPadMm = 2 * 1.2 + 2 * 0.265;
  const chipH = font.linePt * PT_TO_MM + 0.6 + 0.53;
  const gap = 1.2;
  const items: [string, string][] = [
    ['焦段', tidyParam(params.focalLength, 'focal')],
    ['光圈', tidyParam(params.aperture, 'aperture')],
    ['快门', tidyParam(params.shutter, 'shutter')],
    ['ISO', tidyParam(params.iso, 'iso')],
    ['调色', tidyParam(params.colorGrade, 'color')],
  ].filter(([, v]) => Boolean(v && v.trim())) as [string, string][];
  if (items.length === 0) return 0;
  let rows = 1;
  let rowW = 0;
  for (const [k, v] of items) {
    const cw = singleLineWidthMm(`${k}${v}`, font) + chipPadMm;
    if (rowW > 0 && rowW + gap + cw > widthMm) {
      rows += 1;
      rowW = 0;
    }
    rowW += (rowW > 0 ? gap : 0) + cw;
  }
  return (rows * chipH + (rows - 1) * gap) / 10;
}

/** 拍摄手法：五行「标签 + 正文」，按 pdf-grid 的 techniqueRows 同一套宽度算 */
function techniqueNeedCm(a: PhotoAnalysis, pt: number, widthMm: number, family: string): number {
  const t = a.technique;
  if (!t) return 0;
  const font = makeFont(family, pt, pt * 1.5);
  const textWidth = Math.max(6, widthMm - 2.6 * pt * PT_TO_MM - 1.5);
  const rows: [keyof typeof t, string][] = [
    ['composition', '构图'],
    ['lighting', '光线'],
    ['color', '色彩'],
    ['lens', '镜头'],
    ['post', '后期'],
  ];
  let sum = 0;
  let count = 0;
  for (const [key] of rows) {
    const text = normalizeText(String(t[key] ?? ''));
    if (!text) continue;
    sum += measureHeightMm(text, textWidth, font) + 0.5;
    count += 1;
  }
  return count === 0 ? 0 : sum / 10;
}

/** 标签：整串按真实宽度量高度（渲染端也是把一个一个词往上加） */
function tagsNeedCm(a: PhotoAnalysis, pt: number, widthMm: number, family: string): number {
  const words = (a.tags ?? []).map((tag) => '#' + tag.trim()).filter((w) => w.length > 1);
  if (words.length === 0) return 0;
  const tagPt = Math.max(7.5, pt - 1);
  const font = makeFont(family, tagPt, tagPt * 1.55);
  return measureHeightMm(words.join('\u2002'), widthMm, font) / 10;
}

/** 评分：总分一行 + 各维度按列数折行（与 pdf-grid 的 scoreHtml 同口径） */
function scoreNeedCm(a: PhotoAnalysis, pt: number, widthCm: number): number {
  if (!a.score) return 0;
  const perLine = widthCm >= 6.5 ? 3 : 2;
  const lines = Math.ceil(6 / perLine);
  const numH = 2.2 * pt * PT_TO_MM;
  const lineH = 0.9 * pt * 1.45 * PT_TO_MM + 0.4;
  // 2.93mm 是 .module 的上下 padding + 边框
  return (2.93 + numH + lines * lineH) / 10;
}
