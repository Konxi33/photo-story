// src/lib/export/pptx.ts
'use client';

// 导出 PPT：封面一页 + 每张照片一页。
// pptxgenjs 的浏览器包放在 public/vendor，运行时按需加载，不打进 Next bundle。
//
// 0.8.7：版式可选（用户说「PPT 固定排版不能自定义」）。
//   split   图左文右 —— 讲解稿，一段故事能读下来（默认，跟之前一样）
//   stacked 图占上半、文字带在下 —— 竖构图照片不再被挤成窄条
//   full    一整页大图，标题与参数压在图下 —— 放映时像画册跨页
// 画幅 16:9 / 4:3 也能选；所有坐标都按画幅算，不再写死 13.333×7.5。

import { AssetRepository } from '@/lib/db';
import { formatDate } from '@/lib/utils';
import type { ExportSettings, ExportStage, Photo, Project } from '@/types/domain';

import { bodyFontOption, headFontOption, paperTintOption } from './bookStyle';
import {
  beginSlideAudit,
  buildPptxReport,
  endSlideAudit,
  recordSlide,
  type ExportAuditReport,
} from './audit';
import { isBlockId, type PhotoBlockId } from './blocks';
import { resolveEdition } from './edition';
import { applyFrame } from './frame';
import { renderFileName } from './file-name';
import { planSlide, type SlidePlan } from './slide-plan';
import { applyPptxMotion, DEFAULT_MOTION_LEVEL } from './pptx-motion';
import { paramLineInline } from './params';
import { formatCamera, formatExifLine } from '@/lib/image/exif';
import { encodeImageForDocx, type EncodedImage } from './image-encode';
import { saveDocument } from './output';
import {
  WRAP_SAFE_MM,
  fitText,
  makeFont,
  measureLines,
  normalizeText,
  wrapDetail,
} from './text-measure';

/**
 * 0.8.5：PPT 底色跟着「纸面底色」走。
 * 之前封面和每页都写死 'FBFAF7'，用户选米白导出还是白的（m07076）。
 */
function pptPaper(settings: ExportSettings | undefined): string {
  return paperTintOption(settings?.paper).bg.replace('#', '').toUpperCase();
}

/** 纸色越深，正文颜色越浅 —— 墨黑纸上印深灰字等于没字 */
function pptInk(settings: ExportSettings | undefined): { strong: string; body: string; soft: string } {
  const dark = settings?.paper === 'night';
  return dark
    ? { strong: 'F2EFE9', body: 'D8D3CA', soft: 'A29C92' }
    : { strong: '1A1A1A', body: '3A3A3A', soft: '8A8A8A' };
}

/** pptxgenjs 浏览器包的运行期形态（只用到其中几个方法） */
interface PptxSlide {
  background?: { color: string };
  addText: (text: string, options: Record<string, unknown>) => void;
  addImage: (options: Record<string, unknown>) => void;
  addShape?: (shape: unknown, options: Record<string, unknown>) => void;
}

interface PptxInstance {
  layout: string;
  author: string;
  title: string;
  addSlide: () => PptxSlide;
  write: (options: { outputType: string }) => Promise<unknown>;
}

interface PptxConstructor {
  new (): PptxInstance;
  ShapeType?: Record<string, string>;
}

declare global {
  interface Window {
    PptxGenJS?: PptxConstructor;
  }
}

const VENDOR_SRC = '/vendor/pptxgen.bundle.js';
let loading: Promise<PptxConstructor> | null = null;

function loadPptx(): Promise<PptxConstructor> {
  if (typeof window === 'undefined') return Promise.reject(new Error('仅支持浏览器环境'));
  if (window.PptxGenJS) return Promise.resolve(window.PptxGenJS);
  if (loading) return loading;

  loading = new Promise<PptxConstructor>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = VENDOR_SRC;
    script.async = true;
    script.onload = () => {
      if (window.PptxGenJS) resolve(window.PptxGenJS);
      else reject(new Error('PPT 组件加载失败'));
    };
    script.onerror = () => reject(new Error('PPT 组件加载失败，请检查 public/vendor 是否完整'));
    document.head.appendChild(script);
  });

  return loading;
}

export interface ExportPptxParams {
  project: Project;
  photos: Photo[];
  imageEdge?: number;
  /** 相框与水印设置 */
  settings?: ExportSettings;
  onProgress?: (done: number, total: number) => void;
  /** 0.9.2：真实阶段（准备 → 排版 → 写 XML/动效 → 存盘） */
  onStage?: (stage: ExportStage, message: string, detail?: string) => void;
  /** 0.5.4：固定导出目录 */
  outputDir?: string;
}

type PptLayoutId = 'book' | 'split' | 'stacked' | 'full';

/** 画幅：16:9 是 13.333×7.5 英寸，4:3 是 10×7.5 英寸 */
function slideSize(settings: ExportSettings | undefined): { w: number; h: number; layout: string } {
  return settings?.pptAspect === 'standard'
    ? { w: 10, h: 7.5, layout: 'LAYOUT_4x3' }
    : { w: 13.333, h: 7.5, layout: 'LAYOUT_WIDE' };
}

/**
 * 0.8.8：默认跟着排版台排（book）。
 *
 * 0.8.7 给了三种固定版式，但用户要的是「我在排版台上摆成什么样，导出的 PPT 就是
 * 什么样」。所以 book 成为默认；split/stacked/full 留作「不想用排版台时」的快捷版式。
 */
function pptLayoutOf(settings: ExportSettings | undefined): PptLayoutId {
  const value = settings?.pptLayout as string | undefined;
  if (value === 'split' || value === 'stacked' || value === 'full') return value;
  return 'book';
}

const MARGIN = 0.55;

/**
 * PPT 的字体跟 Word/PDF 用同一套设置（0.8.10）。
 * head：封面书名、照片标题；body：参数、正文、标签、说明。
 * pptxgenjs 只认字体名，所以要拿 bookStyle 里登记的中文字体名。
 */
function pptFaces(settings?: ExportSettings): { head: string; body: string } {
  return {
    head: headFontOption(settings?.headFont).word,
    body: bodyFontOption(settings?.bodyFont).word,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + chunk)) as unknown as number[],
    );
  }
  return btoa(binary);
}

function fitBox(
  image: { width: number; height: number },
  box: { w: number; h: number },
): { w: number; h: number } {
  const scale = Math.min(box.w / image.width, box.h / image.height);
  return { w: image.width * scale, h: image.height * scale };
}

/**
 * PowerPoint 的行框常数（1.0.0.1 实测标定）。
 *
 * 以前算高度是 `行数 × 字号 × lineSpacingMultiple`，把它当成 PowerPoint 的排版结果。
 * 用 COM 读 `TextFrame2.TextRange.BoundHeight`（PowerPoint 真实排完的行框）才发现：
 * 单倍行距下行框是 1.2 倍字号（字体 ascent+descent+行间隙），不是 1.0 倍；
 * 多倍行距下行框 ≈ 字号 ×（倍数 + 0.2）—— 实测 15 档字号 × 6 档行距，误差都在 2% 内：
 *
 *   行距 1.00 → 1.200× 字号（8.5/9/12/15/24/30pt 全部精确命中 1.2）
 *   行距 1.10 → 1.30×（26pt：33.76pt 实测 vs 33.8 估算）
 *   行距 1.20 → 1.40×（17pt：23.82 vs 23.8）
 *   行距 1.35 → 1.55×（26pt：41.08 vs 40.3，8.5pt：13.09 vs 13.18）
 *
 * 短期后果是每块都比原先「矮」15% 左右，于是行数算得刚刚好、PowerPoint 却多排一行，
 * 文字底边顶出文本框压到下一块（实测 book 版式正文多出 0.17in、拍摄手法多出 0.32in）。
 */
/**
 * 行框在 PowerPoint 里比「字号 × 倍数」多出来的那一截（以字号为单位）。
 *
 * 15 档字号 × 6 档行距的 COM 实测：真实行框 ≈ 字号 × (倍数 + 0.2)，倍数越小
 * 差得越远（倍数 1.0 时正好是字号的 1.2 倍）。取 0.25 而不是 0.20 是因为长段落
 * 的实测略高于两行短段的实测 —— 600 字正文 13pt/1.3 排了 17 行、实测 4.762in，
 * 按 0.20 估只有 4.604in，差 1.2%，正好把最后一行顶出框。
 * 量得略高一点代价只是偶尔小半档字号，量低了是文字压到页脚上，两害相权取其高。
 */
const PPT_LINE_AIR = 0.25;

/** 一行在 PowerPoint 里真正占的高度（pt） */
export function pptLinePt(sizePt: number, lineMult: number): number {
  return sizePt * (lineMult + PPT_LINE_AIR);
}

/**
 * 1.0.0.1：多段文字按「段」量，不再把换行压成空格。
 *
 * 拍摄手法是 `构图 · …\n光线 · …\n色彩 · …` 三段。以前 `normalizeText` 把换行折成
 * 一个空格，三段的字数被当成一段来折行 —— 估出 2 行、PowerPoint 排了 3 段 3 行，
 * 每页的拍摄手法块都比框高出 0.24in，压到页底那条「全文见后续页」上。
 * 段间空行（stacked 版式用它分隔评分/手法/标签）在 PowerPoint 里也占一行，因此照数。
 */
function normalizeParagraphs(text: string): string {
  return text
    .split(/\r?\n/)
    .map((p) => p.replace(/[ \t\u3000]+/g, ' ').trim())
    .join('\n');
}

/** 按段折行求和；空段按一行算（PowerPoint 的空段也占一行） */
function paragraphLines(text: string, widthMm: number, font: ReturnType<typeof makeFont>): number {
  let lines = 0;
  for (const para of text.split('\n')) {
    lines += para ? measureLines(para, widthMm, font) : 1;
  }
  return lines;
}

/**
 * 0.8.7：文字高度不再「按字数估」，改用 text-measure 的真实测量。
 *
 * 之前用 `perLine = widthIn*72/(sizePt*1.02)` 估每行字数，中文夹标点时实际行数比估计多
 * 15% 以上，PowerPoint 里文字就漫过 `h` 压到下一块上（用户看到的「文字叠在一起」）。
 * 这里跟 PDF/Word 走同一套测量口径，估计即所见 —— 「所见」按上面标定的行框算。
 */
function textInches(text: string, sizePt: number, widthIn: number, lineMult = 1.25, family = 'serif', weight = 400): number {
  const clean = normalizeParagraphs(text);
  if (!clean) return 0;
  const linePt = pptLinePt(sizePt, lineMult);
  const lines = paragraphLines(
    clean,
    Math.max(8, widthIn * 25.4 - WRAP_SAFE_MM),
    makeFont(family, sizePt, linePt, weight),
  );
  return (lines * linePt) / 72;
}


interface FittedBlock {
  /** 实际要写的文字（排不下时按整句丢掉尾巴、补省略号） */
  text: string;
  /** 实际字号 */
  size: number;
  /** 实际高度（英寸） */
  height: number;
  /** 被省略号截过了 */
  truncated: boolean;
}

/**
 * 一次算好「写什么、多大字、占多高」：
 * 1. 先在 size..minSize 之间找能把整段放下（不截断）的最大字号；
 * 2. 最小字号还放不下，就按整句丢尾 + 省略号（fitText 的规则），保证绝不漫出框。
 */
export function fitPptBlock(
  text: string,
  sizePt: number,
  widthIn: number,
  maxHeightIn: number,
  minSize = 8,
  lineMult = 1.25,
  family = 'serif',
  weight = 400,
): FittedBlock {
  const clean = normalizeParagraphs(text);
  const widthMm = Math.max(8, widthIn * 25.4 - WRAP_SAFE_MM);
  if (!clean || maxHeightIn <= 0.05) {
    return { text: '', size: sizePt, height: 0, truncated: Boolean(clean) };
  }
  let size = Math.max(minSize, sizePt);
  while (size > minSize) {
    const h = textInches(clean, size, widthIn, lineMult, family, weight);
    if (h <= maxHeightIn) return { text: clean, size, height: h, truncated: false };
    size = Math.max(minSize, size - 0.5);
  }
  if (!clean.includes('\n')) {
    const fit = fitText(clean, widthMm, maxHeightIn * 25.4, makeFont(family, size, pptLinePt(size, lineMult), weight));
    return {
      text: fit.text,
      size,
      height: fit.heightMm / 25.4,
      truncated: fit.truncated,
    };
  }
  // 多段文字（拍摄手法、评分栏）：fitText 只认单段（它会把换行折成空格），
  // 所以这里按段处理 —— 整段放得下就整段留，最后一段放不下才截它。
  const font = makeFont(family, size, pptLinePt(size, lineMult), weight);
  const lineIn = pptLinePt(size, lineMult) / 72;
  const maxLines = Math.max(0, Math.floor((maxHeightIn + 1e-6) / lineIn));
  const paragraphs = clean.split('\n');
  const kept: string[] = [];
  let used = 0;
  for (let i = 0; i < paragraphs.length; i += 1) {
    const para = paragraphs[i];
    const need = para ? measureLines(para, widthMm, font) : 1;
    if (used + need <= maxLines) {
      kept.push(para);
      used += need;
      continue;
    }
    const room = maxLines - used;
    if (para && room >= 1) {
      const fit = fitText(para, widthMm, room * lineIn * 25.4, font);
      if (fit.text) kept.push(fit.text);
    }
    break;
  }
  const outText = kept.length > 0 ? kept.join('\n') : '';
  return {
    text: outText,
    size,
    height: (used > maxLines ? maxLines : used) * lineIn,
    truncated: true,
  };
}

/**
 * 0.9.0：满版版式的底部说明带高度跟着内容走。
 *
 * 以前写死 `SLIDE_H * 0.17`（16:9 上约 1.27in）：长标题在带里只够两行，第三行被
 * 收成省略号，短标题又白占一条，图片区跟着白丢高度。现在先按带的最宽排版量一遍
 * 标题（最多两行）和副行，再决定带高 —— 标题不再被截，短标题的照片也能更满。
 */
const FULL_BAND_MIN_H = 1.02;
const FULL_BAND_MAX_H = 1.72;

function planFullBand(
  title: string,
  sub: string,
  fontScale: number,
  bandW: number,
  fitBlock: typeof fitPptBlock = fitPptBlock,
): { height: number; titleFitted: FittedBlock; subFitted: FittedBlock } {
  const titleW = bandW - bandW * 0.42 - 0.3;
  const titleFitted = fitBlock(title, 21 * fontScale, titleW, 0.78, 13, 1.1);
  const subFitted = fitBlock(sub, 9 * fontScale, bandW, 0.66, 7.5, 1.25);
  const need = 0.14 + titleFitted.height + 0.12 + subFitted.height + 0.2;
  const height = Math.max(FULL_BAND_MIN_H, Math.min(FULL_BAND_MAX_H, need));
  return { height, titleFitted, subFitted };
}

/** 续页按整行分段，不加省略号、不丢尾字，码点切分避免拆开 emoji。 */
export function splitPptText(text: string, widthIn: number, heightIn: number, sizePt: number, family: string): string[] {
  const clean = normalizeText(text);
  if (!clean) return [];
  // 续页的行数必须按 PowerPoint 真实行框算，否则按页切出来的块在 PPT 里仍会漫出框
  const bodyLinePt = pptLinePt(sizePt, LINE_BODY);
  const linesPerPage = Math.floor(heightIn * 72 / bodyLinePt);
  if (linesPerPage < 1) throw new Error('PPT 续页文字区域不足一行');
  const chars = Array.from(clean);
  const wrapped = wrapDetail(clean, widthIn * 25.4 - WRAP_SAFE_MM, makeFont(family, sizePt, bodyLinePt));
  const pages: string[] = [];
  let start = 0;
  for (let line = linesPerPage - 1; line < wrapped.ends.length + linesPerPage - 1; line += linesPerPage) {
    const end = wrapped.ends[Math.min(line, wrapped.ends.length - 1)];
    pages.push(chars.slice(start, end).join(''));
    start = end;
  }
  return pages;
}

// ── 0.9.4：book 版式右栏改成「整栏一个字号」──────────────────────────────
//
// 0.9.1 的写法是「每块各自 fitBlock 到自己的格子里，再把单页富余放大一轮」：
// 同一页里评分拿到 13.42pt、拍摄手法被格子卡在 12.92pt，一本文档实测出现
// 24.4 / 13.42 / 12.92 / 7.4 四档字，翻页时正文忽大忽小，像两本书拼的。
//
// 现在先把全书每一栏「最大能放多大」解出来，取全书最小值当唯一正文字号：
// 一本文档只剩三档 —— 标签 7.4 / 正文 S / 标题 T。剩下的高度全给段间呼吸，
// 所以满页自然收紧、空页自然拉开（这正是「页与页之间的呼吸」），
// 而不再靠逐页换字号去填，那会让字号档数跟着页数一起散掉。
export const GAP_BASE = 0.18;
const GAP_AFTER_TITLE = 0.12;
const LINE_BODY = 1.35;
const LINE_TITLE = 1.16;
const PLACE_SLACK = 1.1;
const LABEL_PT = 7.4;
export const BODY_PT_MAX = 14;
export const BODY_PT_MIN = 9;
const TITLE_PT_MAX = 30;
/** 段间最宽拉到多少：空页要靠它撑满，满页则由下面的算式自然收紧到 GAP_BASE */
const GAP_FILL_MAX = 1.1;
/**
 * 页底目标尾巴。留一点而不是贴到底：版心边界是看不见的，
 * 贴到底反而像内容被裁掉了；0.22in 约等于一个标签的高度，视觉上「收住了」。
 */
export const PAGE_TAIL_AIR = 0.22;

export interface BookItem {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontPt: number;
  text: string;
  label?: string;
  isTitle: boolean;
  boxW: number;
  inline: boolean;
  labelH: number;
}

/** 一页 book 版式上要写的字（与坐标无关的纯数据，两遍式排版各取一次） */
function bookTexts(photo: Photo, index: number): Record<string, { text: string; label?: string }> {
  const a = photo.status === 'success' ? photo.analysis : undefined;
  const titleText = (a?.title || photo.fileName || '').trim();
  const paramLine = paramLineInline(a?.params);
  const storyText = (a?.story ?? '').trim();
  const scoreLine = a?.score
    ? '总分 ' +
      a.score.overall.toFixed(1) +
      '　构图 ' +
      a.score.breakdown.composition.toFixed(0) +
      '　光线 ' +
      a.score.breakdown.lighting.toFixed(0) +
      '　调色 ' +
      a.score.breakdown.color.toFixed(0)
    : '';
  const techLines = a
    ? ([
        ['构图', a.technique.composition],
        ['光线', a.technique.lighting],
        ['色彩', a.technique.color],
      ] as const)
        .filter(([, v]) => v && v.trim())
        .map(([k, v]) => k + ' · ' + v)
        .join('\n')
    : '';
  const tagLine = a && a.tags.length > 0 ? a.tags.slice(0, 5).map((t) => '#' + t).join(' ') : '';
  const adviceList = (list: unknown): string[] =>
    Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  const adviceText = adviceList(a?.improve ?? a?.scoreAdvice)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join('\n');
  const exifLine = photo.exif
    ? [formatCamera(photo.exif), formatExifLine(photo.exif)].filter(Boolean).join('  ·  ')
    : a?.params
      ? [a.params.focalLength, a.params.aperture].filter((v) => v && v.trim()).join('  ·  ')
      : '';
  const categoryText = a?.tags?.[0]?.trim() || a?.mood?.trim() || '';
  return {
    title: { text: titleText },
    story: { text: storyText },
    params: { text: paramLine, label: '参数' },
    exif: { text: exifLine, label: '机身' },
    score: { text: scoreLine, label: '评分' },
    advice: { text: adviceText, label: '改进' },
    technique: { text: techLines, label: '拍摄手法' },
    tags: { text: tagLine, label: '标签' },
    mood: { text: (a?.mood ?? '').trim(), label: '氛围' },
    alt: { text: (a?.alt ?? '').trim(), label: '无障碍' },
    category: { text: categoryText, label: '类别' },
    index: { text: 'No.' + String(index).padStart(2, '0') },
  };
}

function buildBookItems(
  plan: SlidePlan,
  texts: Record<string, { text: string; label?: string }>,
): BookItem[] {
  const out: BookItem[] = [];
  for (const box of plan.boxes) {
    if (box.id === 'image') continue;
    const content = texts[box.id];
    if (!content || !content.text) continue;
    const isTitle = box.id === 'title';
    const boxW = Math.max(0.5, box.w - 0.06);
    // 矮格（一行高）把标签与内容压在同一行，省掉标签行
    const inline = box.h < 0.42 || box.inline === true || !content.label;
    out.push({
      id: box.id,
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      fontPt: box.fontPt,
      text: content.text,
      label: content.label,
      isTitle,
      boxW,
      inline,
      labelH: inline ? 0 : 0.17,
    });
  }
  return out;
}

/** 按左边界归栏（同一栏的块 x 相同），栏内按画布上的先后排 */
export function groupBookColumns(items: BookItem[]): Map<number, BookItem[]> {
  const columns = new Map<number, BookItem[]>();
  for (const item of items) {
    const key = Math.round(item.x * 100);
    const list = columns.get(key);
    if (list) list.push(item);
    else columns.set(key, [item]);
  }
  for (const list of columns.values()) list.sort((a, b) => a.y - b.y);
  return columns;
}

/** 某块在指定字号下占的高度（含标签行与摆放余量），与摆的时候同一套算式 */
export function bookBlocks(item: BookItem, sizePt: number): number {
  const lineMult = item.isTitle ? LINE_TITLE : LINE_BODY;
  const body = item.inline && item.label ? item.label + '　' + item.text : item.text;
  return (
    (item.inline ? 0 : item.labelH) +
    Math.max(0.12, textInches(body, sizePt, item.boxW, lineMult) * PLACE_SLACK)
  );
}

/** 一栏在给定字号下总共多高 */
export function columnHeightAt(list: BookItem[], bodyPt: number, titlePt: number, gap: number): number {
  let sum = 0;
  for (const item of list) sum += bookBlocks(item, item.isTitle ? titlePt : bodyPt);
  return sum + Math.max(0, list.length - 1) * gap;
}

/** 这一栏最大能撑到多大正文（按 GAP_BASE 的紧间距算，留得住就是满页的样子） */
export function bodyFitFor(list: BookItem[], titlePt: number, budget: number, cap: number): number {
  for (let size = cap; size >= BODY_PT_MIN; size -= 0.25) {
    if (columnHeightAt(list, size, titlePt, GAP_BASE) <= budget) return size;
  }
  return BODY_PT_MIN;
}

/**
 * 两遍式的第一遍：只量版面，不出图。
 * 产物是「全书共用的标题字号」和「全书共用的正文字号」——
 * 有了它们，同一本册子里不会出现第三种正文字号。
 */
function planBookType(
  photos: Photo[],
  settings: ExportSettings | undefined,
  slide: { w: number; h: number; margin: number },
  edition: ReturnType<typeof resolveEdition>,
): { bodyPt: number; titlePt: number } {
  // 正文字号上限跟着画幅走：4:3 的版心窄，同样的 pt 会显得更大
  const cap = Math.min(BODY_PT_MAX, Math.max(BODY_PT_MIN, 11 * (slide.w / 13.333) * 1.22));
  type Column = { list: BookItem[]; budget: number };
  const pages: Column[][] = [];
  for (let i = 0; i < photos.length; i += 1) {
    const plan = planSlide({
      photo: photos[i],
      index: i + 1,
      layout: edition.layout,
      settings: settings ?? ({} as ExportSettings),
      slide,
      edition: edition.edition,
      scale: edition.scale,
      photoRatio: edition.photoRatio,
    });
    const items = buildBookItems(plan, bookTexts(photos[i], i + 1));
    const cols: Column[] = [];
    for (const list of groupBookColumns(items).values()) {
      const first = list[0];
      const last = list[list.length - 1];
      // 栏的预算一律延长到版心底（与 0.9.1 的 PAGE_BOTTOM 口径一致）
      const budget = Math.max(
        last.y + last.h - first.y,
        slide.h - slide.margin - first.y,
      );
      cols.push({ list, budget });
    }
    pages.push(cols);
  }

  // 标题：先按各自的格子求出能用多大，再取全书最小 —— 大标题落到小格子里
  // 会压到下面的块，所以整本书跟着最紧的那一页走。
  let titlePt = TITLE_PT_MAX;
  for (const cols of pages) {
    for (const { list } of cols) {
      for (const item of list) {
        if (!item.isTitle) continue;
        const fitted = fitPptBlock(
          item.text,
          Math.min(item.fontPt, TITLE_PT_MAX),
          item.boxW,
          Math.max(0.16, (item.h - 0.02) * 0.95),
          6.5,
          LINE_TITLE,
        );
        titlePt = Math.min(titlePt, fitted.size);
      }
    }
  }
  titlePt = Math.max(12, titlePt);

  // 正文：每栏各算「最多能撑到多大」，取全书最小值。
  // 一整本共用一个字号，宁可让空页靠拉大段间去充盈，也不让字号跟着页跑。
  let bodyPt = cap;
  for (const cols of pages) {
    for (const { list, budget } of cols) {
      // 减掉页底尾巴：这里求的是「排版时刚好放得下」的字号，
      // 而排版时还会在页底留 PAGE_TAIL_AIR，不减就会每页都差这一点点而溢出。
      bodyPt = Math.min(bodyPt, bodyFitFor(list, titlePt, budget - PAGE_TAIL_AIR, cap));
    }
  }
  return { bodyPt: Math.max(BODY_PT_MIN, bodyPt), titlePt };
}

export async function exportToPptx(
  params: ExportPptxParams,
): Promise<{
  fileName: string;
  bytes: number;
  filePath?: string;
  /** 指定目录写失败、已回退成下载时的原因（0.9.0） */
  failedReason?: string;
  report?: ExportAuditReport;
}> {
  const { project, photos, onProgress, onStage } = params;
  // 0.8.9：导出体检 —— 每页印了什么、哪些块被让位，边排边记
  beginSlideAudit();
  const edge = params.imageEdge ?? 1600;
  const settings = params.settings;
  const layoutId = pptLayoutOf(settings);
  const { w: SLIDE_W, h: SLIDE_H, layout } = slideSize(settings);
  const paper = pptPaper(settings);
  const ink = pptInk(settings);
  // 4:3 时同字号会显得更大，按画幅宽度等比缩一点字号
  const FACES = pptFaces(settings);
  const fontScale = SLIDE_W / 13.333;

  const Pptx = await loadPptx();
  const pptx = new Pptx();
  // 0.8.5：必须用 LAYOUT_WIDE（13.333×7.5 英寸）。原来写 'LAYOUT_16x9'，
  // 但 pptxgenjs 的 LAYOUT_16x9 是 10×5.63 英寸 —— 所有 x/y 都按 13.333 算，
  // 结果图片比框宽、右栏文字直接跑到幻灯片外面被裁掉（用户说的「PPT 一坨」）。
  pptx.layout = layout;
  pptx.author = '照片故事';
  pptx.title = project.name;
  let continuationCount = 0;
  const appendTextPages = (texts: Iterable<string>, photoId: string, label: string) => {
    for (const text of texts) {
      const size = 14;
      const width = SLIDE_W - MARGIN * 2;
      const height = SLIDE_H - MARGIN * 2 - 0.65;
      const chunks = splitPptText(text, width, height - 0.15, size, bodyFontOption(settings?.bodyFont).css);
      chunks.forEach((chunk, index) => {
        const continuation = pptx.addSlide();
        continuation.background = { color: paper };
        continuation.addText(`${label} · 全文 ${index + 1}/${chunks.length}`, {
          x: MARGIN, y: MARGIN, w: width, h: 0.3, margin: 0,
          fontSize: 10, fontFace: FACES.body, color: ink.soft,
        });
        continuation.addText(chunk, {
          x: MARGIN, y: MARGIN + 0.65, w: width, h: height, margin: 0,
          fontSize: size, fontFace: FACES.body, color: ink.body,
          lineSpacingMultiple: LINE_BODY, valign: 'top',
        });
        recordSlide({ photoId, blocks: ['story'], dropped: [], fill: 0.8, note: '全文续页（保留超出版面的原文）' });
        continuationCount += 1;
      });
    }
  };

  const cover = pptx.addSlide();
  cover.background = { color: paper };

  /** 把一张处理过的照片放进某个框里（居中、等比、不裁切） */
  const place = (
    slide: PptxSlide,
    encoded: EncodedImage,
    box: { x: number; y: number; w: number; h: number },
  ): { x: number; y: number; w: number; h: number } => {
    const size = fitBox(encoded, { w: box.w, h: box.h });
    const pos = {
      x: box.x + (box.w - size.w) / 2,
      y: box.y + (box.h - size.h) / 2,
      w: size.w,
      h: size.h,
    };
    slide.addImage({
      data: 'image/jpeg;base64,' + bytesToBase64(encoded.data),
      x: pos.x,
      y: pos.y,
      w: pos.w,
      h: pos.h,
    });
    return pos;
  };

  const coverPhoto = photos[0];
  // 0.8.7：封面改成「满版图 + 压深色条」——画册封面该有的样子。
  // 之前是 contain 放进一个 40% 高的框里，3:2 的横图只占半页宽、四周一片纸白，
  // 印出来像「图片没放好」而不是封面。
  if (coverPhoto) {
    try {
      const asset = await AssetRepository.get(coverPhoto.id, 'doc');
      if (asset) {
        const framed =
          !settings || (settings.frame === 'none' && !settings.watermark)
            ? asset.blob
            : await applyFrame(asset.blob, {
                style: settings.frame ?? 'none',
                watermark: settings.watermark,
                device: settings.watermarkText,
                author: settings.watermarkAuthor,
                params: coverPhoto.analysis?.params,
              });
        const encodedCover = await encodeImageForDocx(
          framed,
          Math.max(edge, 2400),
          framed === asset.blob ? coverPhoto.id : coverPhoto.id + ':frame',
        );
        // 满版：等比放大到盖住整页，多出来的部分落在页面外，PowerPoint 不会画出去
        const scale = Math.max(SLIDE_W / encodedCover.width, SLIDE_H / encodedCover.height);
        const w = encodedCover.width * scale;
        const h = encodedCover.height * scale;
        cover.addImage({
          data: 'image/jpeg;base64,' + bytesToBase64(encodedCover.data),
          x: (SLIDE_W - w) / 2,
          y: (SLIDE_H - h) / 2,
          w,
          h,
        });
      }
    } catch {
      /* 封面图失败不影响导出 */
    }
  }

  /**
   * 0.9.0：装饰（压暗底、细分隔线）统一走 canvas 生成的 PNG。
   *
   * 原来用 `Pptx.ShapeType.rect` + `addShape` 画，但 public/vendor 里这份 pptxgenjs
   * 根本没有 ShapeType —— `if (!rect) return` 于是每次都静默跳过：封面上那条白线
   * 从来没画出来过，下半页的压暗底也没画，白字是直接压在照片上的（浅色照片上
   * 书名几乎看不清）。图片是各家渲染器都认的元素，所以改成画图。
   */
  const pngCache = new Map<string, string>();
  /** 造一张图，返回 pptxgenjs 认的 data 字符串（自己去掉 data: 前缀，和封面图一致） */
  const makePng = (key: string, w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): string => {
    const hit = pngCache.get(key);
    if (hit) return hit;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      paint(ctx);
      const data = canvas.toDataURL('image/png').replace(/^data:/, '');
      pngCache.set(key, data);
      return data;
    } catch {
      return '';
    }
  };

  /**
   * 封面压暗底：从透明渐变到黑的竖条。
   * 纯色块会把照片切出一道硬边，渐变才像画册封面（上不压图、下压得住字）。
   * 0.9.0：底端alpha 提到 0.62 —— 之前 0.4 时书名压在中灰车身上几乎看不清。
   */
  const scrim = (
    slide: PptxSlide,
    box: { x: number; y: number; w: number; h: number },
    transparency = 38,
  ): boolean => {
    const alpha = Math.max(0.15, Math.min(0.95, 1 - transparency / 100));
    const key = `scrim:${alpha.toFixed(2)}`;
    const data = makePng(key, 8, 256, (ctx) => {
      const g = ctx.createLinearGradient(0, 0, 0, 256);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.35, `rgba(0,0,0,${(alpha * 0.62).toFixed(3)})`);
      g.addColorStop(1, `rgba(0,0,0,${alpha.toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 8, 256);
    });
    if (!data) return false;
    try {
      slide.addImage({ data, ...box });
      return true;
    } catch {
      return false;
    }
  };

  /**
   * 一条细线（分隔用）。
   * 同 scrim：这个 vendor 包里没有 ShapeType，形状画线等于没画，所以直接画图。
   * 1×1 像素拉伸成一条线，任何渲染器都不会丢。透明度走 canvas 的 alpha。
   */
  const smLine = (
    slide: PptxSlide,
    box: { x: number; y: number; w: number; h: number },
    color: string,
    transparency = 30,
  ): void => {
    const alpha = 1 - Math.max(0, Math.min(100, transparency)) / 100;
    const data = makePng(`rule:${color}:${alpha.toFixed(2)}`, 1, 1, (ctx) => {
      ctx.globalAlpha = Math.max(0.05, Math.min(1, alpha));
      ctx.fillStyle = '#' + color;
      ctx.fillRect(0, 0, 1, 1);
    });
    if (!data) return;
    try {
      slide.addImage({ data, ...box });
    } catch {
      /* 放不下就不画这条线，内容不受影响 */
    }
  };
  const coverTextX = MARGIN * 1.4;
  const coverTextW = SLIDE_W - coverTextX * 2;
  const coverTitle = fitPptBlock(project.name, Math.round(Math.min(44, Math.max(26, 40 * fontScale))),
    coverTextW, 1.44, 16, 1.12, headFontOption(settings?.headFont).css, 700);
  const coverTitleH = Math.max(0.62, coverTitle.height + 0.06);
  const coverMetaY = SLIDE_H - MARGIN * 1.6 - 0.3;
  const coverTitleY = coverMetaY - coverTitleH - 0.42;
  const scrimTop = Math.max(SLIDE_H * 0.5, coverTitleY - 0.5);
  scrim(cover, { x: 0, y: scrimTop, w: SLIDE_W, h: SLIDE_H - scrimTop }, 38);

  cover.addText(coverTitle.text, {
    x: coverTextX,
    y: coverTitleY,
    w: coverTextW,
    h: coverTitleH,
    fontSize: coverTitle.size,
    margin: 0,
    lineSpacingMultiple: 1.12,
    bold: true,
    color: 'FFFFFF',
    fontFace: FACES.head,
    valign: 'bottom',
  });

  // 0.9.0：封面字号阶梯 40 / 12 / 9。以前副行 13、元信息 11，只差 2pt，
  // 三行读起来是同一层，封面缺「书名—栏目—版权行」的层次。
  const COPPER = 'C08A4E';
  // 书名上方一条 1.15in 的细铜线：满版照片上起分隔作用，也给出画册扉页的呼吸口
  smLine(cover, { x: coverTextX, y: coverTitleY - 0.34, w: 1.15, h: 0.012 }, COPPER, 8);
  smLine(cover, { x: coverTextX, y: coverTitleY + coverTitleH + 0.16, w: 2.4, h: 0.014 }, 'FFFFFF', 25);

  cover.addText('照片故事', {
    x: coverTextX,
    y: coverMetaY,
    w: coverTextW * 0.5,
    h: 0.3,
    fontSize: Math.round(12 * fontScale),
    color: 'EDE8DE',
    fontFace: FACES.body,
    charSpacing: 3,
  });
  // 0.8.4：日期跟「封面印日期」同一个开关走，关掉后只留张数。
  cover.addText(
    (settings?.showDate === false ? '' : formatDate(new Date()) + ' · ') + '共 ' + photos.length + ' 张',
    {
      x: coverTextX + coverTextW * 0.5,
      y: coverMetaY,
      w: coverTextW * 0.5,
      h: 0.3,
      fontSize: Math.round(9 * fontScale),
      color: 'EDE8DE',
      fontFace: FACES.body,
      align: 'right',
    },
  );

  if (coverTitle.truncated) appendTextPages([project.name], '', '书名');

  // 满版版式：底部留一条纸色说明带，图片按「填满图片区」的比例中心裁切（画册跨页的做法）。
  // 不再用半透明形状压字 —— pptxgenjs 的 ShapeType 在部分构建里拿不到，靠形状压字不可靠。
  // 0.9.0：带高改成按每页内容现算（planFullBand），这里只留图片区的默认高度。
  const fullImgW = SLIDE_W - MARGIN * 2;
  const FULL_BAND_H = Math.max(1.0, Math.min(1.55, SLIDE_H * 0.17));
  const fullImgH = SLIDE_H - MARGIN * 2 - FULL_BAND_H - 0.22;

  // 0.9.4：book 版式要先量一遍全书，才能定下「整本一个标题字号、一个正文字号」
  const edition = resolveEdition(settings, 'ppt');
  const bookType =
    layoutId === 'book'
      ? planBookType(photos, settings, { w: SLIDE_W, h: SLIDE_H, margin: MARGIN }, edition)
      : null;

  let done = 0;
  // 0.9.2：先把「准备」这一步报出去 —— 21 页的册子光套相框、重编码就要十几秒
  onStage?.('collecting', `正在准备 ${photos.length} 张照片…`, '按导出精度重编码，套相框与水印');
  for (const photo of photos) {
    const a = photo.status === 'success' ? photo.analysis : undefined;
    const titleText = (a?.title || photo.fileName || '').trim();
    // 快捷版式可保留摘要，但被缩短的原文紧跟在照片后续页，不能只导出省略号。
    const overflowTexts = new Set<string>();
    const measureBlock: typeof fitPptBlock = (text, size, width, height, min = 8, line = 1.25) => {
      const isTitle = text === titleText;
      const fitted = fitPptBlock(text, size, width, Math.max(0, height - 0.08), min, line,
        isTitle ? headFontOption(settings?.headFont).css : bodyFontOption(settings?.bodyFont).css,
        isTitle ? 700 : 400);
      return fitted;
    };
    const fitBlock: typeof fitPptBlock = (...args) => {
      const fitted = measureBlock(...args);
      if (fitted.truncated && normalizeText(args[0])) overflowTexts.add(normalizeText(args[0]));
      return fitted;
    };
    const paramLine = paramLineInline(a?.params);
    const storyText = (a?.story ?? '').trim();
    const scoreLine = a?.score
      ? '总分 ' +
        a.score.overall.toFixed(1) +
        '　构图 ' +
        a.score.breakdown.composition.toFixed(0) +
        '　光线 ' +
        a.score.breakdown.lighting.toFixed(0) +
        '　调色 ' +
        a.score.breakdown.color.toFixed(0)
      : '';
    const techLines = a
      ? ([
          ['构图', a.technique.composition],
          ['光线', a.technique.lighting],
          ['色彩', a.technique.color],
        ] as const)
          .filter(([, v]) => v && v.trim())
          .map(([k, v]) => k + ' · ' + v)
          .join('\n')
      : '';
    const tagLine = a && a.tags.length > 0 ? a.tags.slice(0, 5).map((t) => '#' + t).join(' ') : '';
    // book 版式的文字统一由 bookTexts() 出（两遍式排版要在循环外先量一遍全书），
    // 这里不再逐页拼装，免得同一句话两处各写一遍、日后改一处漏一处。

    // 0.8.8：book 版式 —— 位置完全由排版台的画布算出来（见 slide-plan.ts）
    const plan =
      layoutId === 'book'
        ? planSlide({
            photo,
            index: done + 1,
            layout: edition.layout,
            settings: settings ?? ({} as ExportSettings),
            slide: { w: SLIDE_W, h: SLIDE_H, margin: MARGIN },
            edition: edition.edition,
            scale: edition.scale,
            photoRatio: edition.photoRatio,
          })
        : null;

    // 0.8.9：体检用 —— 这一页实际印了哪些块、哪些被让位
    if (plan) {
      const printed = plan.boxes
        .map((box) => box.id)
        .filter((id): id is PhotoBlockId => isBlockId(id));
      const dropped = plan.dropped.filter((id): id is PhotoBlockId => isBlockId(id));
      const textArea = plan.boxes
        .filter((box) => box.id !== 'image')
        .reduce((sum, box) => sum + box.w * box.h, 0);
      const slideArea = (SLIDE_W - MARGIN * 2) * (SLIDE_H - MARGIN * 2);
      recordSlide({
        photoId: photo.id,
        blocks: printed,
        dropped,
        fill: slideArea > 0 ? Math.min(1.4, textArea / slideArea + 0.35) : 0.6,
      });
    }

    // 0.9.0：满版版式先量好这一页的说明带高度，图片按「剩多少高」去裁，
    // 这样标题不会被说明带截成省略号，短标题也不会白丢图片高度。
    const fullBand =
      layoutId === 'full'
        ? planFullBand(titleText, storyText || tagLine, fontScale, SLIDE_W - MARGIN * 2, measureBlock)
        : null;
    const fullImgBoxH = fullBand
      ? Math.max(2.2, SLIDE_H - MARGIN * 2 - fullBand.height - 0.22)
      : fullImgH;

    let encoded: EncodedImage | null = null;
    try {
      const asset = await AssetRepository.get(photo.id, 'doc');
      if (asset) {
        const framed =
          !settings || (settings.frame === 'none' && !settings.watermark)
            ? asset.blob
            : await applyFrame(asset.blob, {
                style: settings.frame ?? 'none',
                watermark: settings.watermark,
                device: settings.watermarkText,
                author: settings.watermarkAuthor,
                params: photo.analysis?.params,
              });
        // book 版式：planSlide 已经把图块撑成「格子即取景框」，导出时按同一个宽高比
        // 中心裁切 —— 否则 addImage 同时给 w/h 会把照片拉变形（0.9.4.2 实测圆变椭圆）。
        const bookAspect =
          layoutId === 'book' && plan?.image && plan.image.h > 0.2
            ? plan.image.w / plan.image.h
            : undefined;
        encoded = await encodeImageForDocx(
          framed,
          edge,
          framed === asset.blob ? photo.id : photo.id + ':frame',
          // 满版按说明带让出的高度裁；book 按图块本身裁；分栏版式保持原比例居中。
          layoutId === 'full' ? fullImgW / fullImgBoxH : bookAspect,
        );
      }
    } catch {
      encoded = null;
    }

    const slide = pptx.addSlide();
    slide.background = { color: paper };
    if (!plan) recordSlide({ photoId: photo.id, blocks: ['image', 'title', 'story'], dropped: [], fill: 0.8 });

    if (layoutId === 'book' && plan) {
      // ── 跟着排版台排（0.8.8）────────────────────────────────────────
      // 每块的位置/大小都是画布格子换算来的，跟 PDF 同源（slide-plan.ts），
      // 所以「排版台上怎么摆，PPT 就怎么排」。
      const imageBox = plan.boxes.find((b) => b.id === 'image');
      if (imageBox && encoded) {
        slide.addImage({
          data: 'image/jpeg;base64,' + bytesToBase64(encoded.data),
          x: imageBox.x,
          y: imageBox.y,
          w: imageBox.w,
          h: imageBox.h,
        });
      }

      // 文字按「栏」流式堆叠（0.8.10）：保留画布给的「哪一栏、什么顺序、多宽」，
      // 纵向换成按栏从上往下量着排 —— 读起来是一条连贯的栏，而不是几块各自靠上漂浮。
      const items = buildBookItems(plan, bookTexts(photo, done + 1));
      // 版心底：画布格子给的高度常常只到「内容刚好放下」，落到 16:9 上右栏
      // 会在半页处就结束、下面空出 2~3in（0.9.1 实测 21 页里有 19 页这样）。
      const PAGE_BOTTOM = SLIDE_H - MARGIN;
      const bodyPt = bookType?.bodyPt ?? Math.min(11, BODY_PT_MAX);
      const titlePt = bookType?.titlePt ?? 24;

      for (const list of groupBookColumns(items).values()) {
        const first = list[0];
        // 0.9.4.2：画布只保证块与块之间不重叠，不保证文字不压在照片上 ——
        // 图片被撑满自己的格子后底边会往下走，而栏的起点还停在旧位置，
        // 实测 16:9 slide-full 每页标题都压在照片上 0.5in。这里与图片横向相交的栏
        // 一律从图片底边往下起排。
        const imageBottom = imageBox ? imageBox.y + imageBox.h : 0;
        const hitsImage =
          imageBox !== undefined &&
          list.some((item) => item.x < imageBox.x + imageBox.w - 0.01 && item.x + item.boxW > imageBox.x + 0.01);
        const startY = Math.max(first.y, hitsImage ? imageBottom + GAP_BASE : 0);
        // 画布越过页底不能反过来扩张物理画幅。
        const budget = Math.max(0, PAGE_BOTTOM - startY);
        let sum = 0;
        let titleGap = 0;
        let gaps = 0;
        for (let k = 0; k < list.length; k += 1) {
          const item = list[k];
          sum += bookBlocks(item, item.isTitle ? titlePt : bodyPt);
          if (k < list.length - 1) {
            if (item.isTitle) titleGap += GAP_AFTER_TITLE;
            else gaps += 1;
          }
        }
        // 富余摊给「段与段」而不是塞进某一块：字号是全书统一的，空页唯一能
        // 表达呼吸的地方就是间距。算到页底只剩 PAGE_TAIL_AIR 为止 ——
        // 0.9.1 是「按比例分、封顶 0.2」，实测每页剩 1.5in 以上全堆在页底成洞（1.95in）。
        const room = budget - PAGE_TAIL_AIR - sum - titleGap;
        const gap = gaps > 0 ? Math.max(GAP_BASE, Math.min(GAP_FILL_MAX, room / gaps)) : 0;
        // 兜底：统一字号下这一栏确实装不进页底（画布把格子摆过了版心底，
        // 或正文长到整本书都没法迁就），就只缩这一栏 —— 让一页难看，
        // 好过为了它把整本书的字号压小一档。
        let columnScale = 1;
        if (room < 0 && sum + titleGap > 0) {
          columnScale = Math.max(
            0.62,
            (budget - PAGE_TAIL_AIR - titleGap) / Math.max(0.01, sum),
          );
        }
        const sizeOf = (item: BookItem): number =>
          Math.max(BODY_PT_MIN * 0.8, (item.isTitle ? titlePt : bodyPt) * columnScale);
        const laidGap = room >= 0 ? gap : GAP_BASE;

        let cursor = startY;
        for (const item of list) {
          const size = sizeOf(item);
          const lineMult = item.isTitle ? LINE_TITLE : LINE_BODY;
          const labelH = item.inline ? 0 : item.labelH;
          const bodyText = item.inline && item.label ? item.label + '　' + item.text : item.text;
          const blockH = Math.max(0.12, textInches(bodyText, size, item.boxW, lineMult,
            item.isTitle ? headFontOption(settings?.headFont).css : bodyFontOption(settings?.bodyFont).css,
            item.isTitle ? 700 : 400) * PLACE_SLACK);
          if (cursor + labelH + blockH > PAGE_BOTTOM) {
            overflowTexts.add(normalizeText(bodyText));
            continue;
          }
          if (!item.inline && item.label) {
            slide.addText(item.label, {
              x: item.x,
              y: cursor,
              w: item.boxW,
              h: labelH,
              fontSize: LABEL_PT,
              color: ink.soft,
              fontFace: FACES.body,
              charSpacing: 0.6,
              valign: 'top',
              // 内边距清零：默认左右各留 0.1in，量宽度时没扣掉，正文最后一行会挤到标签上
              margin: 0,
            });
          }
          slide.addText(bodyText, {
            x: item.x,
            y: cursor + labelH,
            w: item.boxW,
            h: blockH,
            fontSize: size,
            bold: item.isTitle,
            color: item.isTitle ? ink.strong : item.id === 'story' ? ink.body : ink.soft,
            fontFace: item.isTitle ? FACES.head : FACES.body,
            valign: 'top',
            lineSpacingMultiple: lineMult,
            margin: 0,
          });
          // 标题下面留 0.12in，和下面各块 0.18in 起的间距区分开，层级才立得住
          cursor += labelH + blockH + (item.isTitle ? GAP_AFTER_TITLE : laidGap);
        }
      }
    } else if (layoutId === 'split') {
      // ── 图左文右（讲解稿）──────────────────────────────────────────
      // 右侧一栏从上往下：标题 → 参数 → 分隔线 → 正文；评分与标签贴页底。
      // 每块的高度都先用 text-measure 真量过，再决定字号/是否收省略号，绝不压到下一块上。
      const imgBox = {
        x: MARGIN,
        y: MARGIN,
        w: SLIDE_W * 0.54 - MARGIN * 2,
        h: SLIDE_H - MARGIN * 2,
      };
      if (encoded) place(slide, encoded, imgBox);
      const textX = MARGIN + imgBox.w + 0.58;
      const textW = SLIDE_W - textX - MARGIN;
      const bottom = SLIDE_H - MARGIN;
      let cursor = MARGIN;

      const title = fitBlock(titleText, 26 * fontScale, textW, 1.3, 15, 1.1);
      if (title.text) {
        slide.addText(title.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
          x: textX,
          y: cursor,
          w: textW,
          h: title.height + 0.1,
          fontSize: title.size,
          bold: true,
          color: ink.strong,
          fontFace: FACES.head,
          valign: 'top',
          lineSpacingMultiple: 1.1,
        });
        cursor += title.height + 0.16;
      }
      if (paramLine) {
        const params = fitBlock(paramLine, 8.5 * fontScale, textW, 0.26, 7.5);
        if (params.text) {
          slide.addText(params.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
            x: textX,
            y: cursor,
            w: textW,
            h: params.height + 0.08,
            fontSize: params.size,
            color: ink.soft,
            fontFace: FACES.body,
            valign: 'top',
            charSpacing: 0.5,
          });
          cursor += params.height + 0.14;
        }
      }
      smLine(slide, { x: textX, y: cursor, w: textW * 0.92, h: 0.012 }, ink.soft, 55);
      cursor += 0.28;

      // 页底固定区（从下往上算，正文不许压进来）
      const footer: { text: string; size: number; color: string; bold: boolean }[] = [];
      if (scoreLine) footer.push({ text: scoreLine, size: 9.5 * fontScale, color: ink.strong, bold: true });
      if (tagLine) footer.push({ text: tagLine, size: 8.5 * fontScale, color: ink.soft, bold: false });
      const footerFitted = footer.map((f) => fitBlock(f.text, f.size, textW, f.bold ? 0.75 : 0.4, 7.5));
      const footerH = footerFitted.reduce((sum, f, i) => sum + (f.text ? f.height : 0) + (i > 0 ? 0.12 : 0), 0);
      // 拍摄手法（构图/光线/色彩…）占一条窄带贴在页底上方：PPT 是讲解用的，
      // 把「怎么拍的」写出来才像作品集的一页；故事短的时候正好用它补满下半栏。
      const techBlock = techLines ? fitBlock(techLines, 8.5 * fontScale, textW, 2.2, 7.5, 1.25) : null;
      const techH = techBlock?.text ? techBlock.height + 0.3 : 0;
      const storyMaxH = bottom - cursor - footerH - techH - (footerH > 0 ? 0.34 : 0);
      if (storyText && storyMaxH <= 0.5) overflowTexts.add(normalizeText(storyText));
      if (storyText && storyMaxH > 0.5) {
        // 从大字号往下试：内容少就往大排（放映时好读），内容多自动缩到 9pt，
        // 都不会超过 storyMaxH —— 这是印刷/画册里的「撑满一栏」规则。
        const story = fitBlock(storyText, 17 * fontScale, textW, storyMaxH, 9, 1.3);
        if (story.text) {
          // 剩的空隙不留在底部，把整段往下挪一点，视觉上压在版的中间
          const slack = Math.max(0, storyMaxH - story.height);
          const dy = slack > 1 ? Math.min(slack * 0.32, 1.5) : 0;
          slide.addText(story.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
            x: textX,
            y: cursor + dy,
            w: textW,
            h: story.height + 0.1,
            fontSize: story.size,
            color: ink.body,
            fontFace: FACES.body,
            valign: 'top',
            lineSpacingMultiple: 1.3,
          });
        }
      }
      if (techBlock?.text) {
        slide.addText(techBlock.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
          x: textX,
          y: bottom - footerH - (footerH > 0 ? 0.24 : 0) - techBlock.height,
          w: textW,
          h: techBlock.height + 0.08,
          fontSize: techBlock.size,
          color: ink.soft,
          fontFace: FACES.body,
          valign: 'top',
          lineSpacingMultiple: 1.25,
        });
      }
      let footerY = bottom - footerH;
      footerFitted.forEach((f, i) => {
        if (!f.text) return;
        slide.addText(f.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
          x: textX,
          y: footerY,
          w: textW,
          h: f.height + 0.08,
          fontSize: f.size,
          bold: footer[i].bold,
          color: footer[i].color,
          fontFace: FACES.body,
          valign: 'top',
          lineSpacingMultiple: 1.2,
        });
        footerY += f.height + 0.12;
      });
    } else if (layoutId === 'stacked') {
      // ── 图上文下（竖构图照片不再被挤成窄条）────────────────────────
      const bandW = SLIDE_W - MARGIN * 2;
      const title = fitBlock(titleText, 24 * fontScale, bandW, 0.62, 15, 1.1);
      const params = paramLine ? fitBlock(paramLine, 8.5 * fontScale, bandW, 0.24, 7.5) : null;
      // 正文左、拍摄手法与评分在右
      const storyW = bandW * 0.6;
      const sideW = bandW - storyW - 0.45;
      const sideText = [scoreLine, techLines, tagLine].filter(Boolean).join('\n\n');
      // 1.0.0.1：图片区高度改成「按下方文字的实际需要」反算。
      // 以前是写死 headH + 1.5，真实数据里评分+拍摄手法+标签三段有 1.7in 高，
      // 于是每页都被 `overflowTexts` 判定装不下 —— 21 页变成 41 页续页。
      // 现在先按各自的名义字号量一遍自然高度，再从图片区里扣。
      const titleNat = title.text ? title : null;
      const paramsNat = params?.text ? params : null;
      const storyNat = storyText ? fitBlock(storyText, 11 * fontScale, storyW, 6, 9, 1.3) : null;
      const sideNat = sideText ? fitBlock(sideText, 8.5 * fontScale, sideW, 6, 7.5, 1.2) : null;
      const textNeed = Math.max(storyNat?.height ?? 0, sideNat?.height ?? 0);
      const reserved =
        0.3 +
        (titleNat ? titleNat.height + 0.1 : 0) +
        (paramsNat ? paramsNat.height + 0.12 : 0) +
        textNeed +
        // 0.2 的呼吸余量：文字区恰好等于自然高度时，fitBlock 会因为 0.08 的框内边距
        // 判定「装不下」而记一次 overflow，于是凭空多出一张续页（实测 21→41 页）。
        0.2;
      const headH = reserved;
      const imgBox = {
        x: MARGIN,
        y: MARGIN,
        w: bandW,
        h: Math.max(2.2, SLIDE_H - MARGIN * 2 - headH),
      };
      const placed = encoded ? place(slide, encoded, imgBox) : null;
      let cursor = (placed ? placed.y + placed.h : imgBox.y + imgBox.h) + 0.3;

      if (title.text) {
        slide.addText(title.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
          x: MARGIN,
          y: cursor,
          w: bandW,
          h: title.height + 0.08,
          fontSize: title.size,
          bold: true,
          color: ink.strong,
          fontFace: FACES.head,
          valign: 'top',
          lineSpacingMultiple: 1.1,
        });
        cursor += title.height + 0.1;
      }
      if (params?.text) {
        slide.addText(params.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
          x: MARGIN,
          y: cursor,
          w: bandW,
          h: params.height + 0.06,
          fontSize: params.size,
          color: ink.soft,
          fontFace: FACES.body,
          valign: 'top',
          charSpacing: 0.5,
        });
        cursor += params.height + 0.12;
      }
      // 正文左、拍摄手法与评分在右（storyW / sideW 已在上面的图片区反算里声明）
      const availH = SLIDE_H - MARGIN - cursor;
      if (storyText && availH <= 0.4) overflowTexts.add(normalizeText(storyText));
      if (storyText && availH > 0.4) {
        const story = fitBlock(storyText, 11 * fontScale, storyW, availH, 9, 1.3);
        if (story.text) {
          slide.addText(story.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
            x: MARGIN,
            y: cursor,
            w: storyW,
            h: story.height + 0.08,
            fontSize: story.size,
            color: ink.body,
            fontFace: FACES.body,
            valign: 'top',
            lineSpacingMultiple: 1.3,
          });
        }
      }
      if (sideText && availH <= 0.4) overflowTexts.add(normalizeText(sideText));
      if (sideText && availH > 0.4) {
        const side = fitBlock(sideText, 8.5 * fontScale, sideW, availH, 7.5, 1.2);
        if (side.text) {
          slide.addText(side.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
            x: MARGIN + storyW + 0.45,
            y: cursor,
            w: sideW,
            h: side.height + 0.08,
            fontSize: side.size,
            color: ink.soft,
            fontFace: FACES.body,
            valign: 'top',
            lineSpacingMultiple: 1.2,
          });
        }
      }
    } else {
      // ── 满版大图 + 纸色说明带（画册跨页）────────────────────────────
      // 0.9.0：说明带高度由 planFullBand 现算，图片区跟着变 —— 标题不再被截成省略号。
      const band = fullBand ?? planFullBand(titleText, storyText || tagLine, fontScale, SLIDE_W - MARGIN * 2, measureBlock);
      const imgBox = { x: MARGIN, y: MARGIN, w: fullImgW, h: fullImgBoxH };
      if (encoded) {
        // encoded 已按图片区的比例裁好，直接铺满，不留 letterbox
        slide.addImage({
          data: 'image/jpeg;base64,' + bytesToBase64(encoded.data),
          x: imgBox.x,
          y: imgBox.y,
          w: imgBox.w,
          h: imgBox.h,
        });
      }

      const bandY = imgBox.y + imgBox.h + 0.22;
      const bandX = MARGIN;
      const bandW = SLIDE_W - MARGIN * 2;
      smLine(slide, { x: bandX, y: bandY, w: bandW, h: 0.012 }, ink.soft, 60);

      const metaW = bandW * 0.42;
      const titleW = bandW - metaW - 0.3;
      const title = band.titleFitted;
      if (title.truncated) overflowTexts.add(normalizeText(titleText));
      if (title.text) {
        slide.addText(title.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
          x: bandX,
          y: bandY + 0.14,
          w: titleW,
          h: title.height + 0.06,
          fontSize: title.size,
          bold: true,
          color: ink.strong,
          fontFace: FACES.head,
          valign: 'top',
          lineSpacingMultiple: 1.1,
        });
      }
      const meta = [paramLine, scoreLine].filter(Boolean).join('　·　');
      if (meta) {
        const metaBlock = fitBlock(meta, 8.5 * fontScale, metaW, 0.34, 7.5, 1.2);
        if (metaBlock.text) {
          slide.addText(metaBlock.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
            x: bandX + titleW + 0.3,
            y: bandY + 0.18,
            w: metaW,
            h: metaBlock.height + 0.06,
            fontSize: metaBlock.size,
            color: ink.soft,
            fontFace: FACES.body,
            align: 'right',
            valign: 'top',
            lineSpacingMultiple: 1.2,
          });
        }
      }
      // 说明带最后一行：故事开头一句（放得下多少写多少，绝不越过页面底边）
      const subY = bandY + 0.14 + title.height + 0.12;
      const subRoom = SLIDE_H - MARGIN - subY;
      if (subRoom <= 0.24 && (storyText || tagLine)) overflowTexts.add(normalizeText(storyText || tagLine));
      if (subRoom > 0.24) {
        const sub = fitBlock(storyText || tagLine, 9 * fontScale, bandW, subRoom, 7.5, 1.25);
        if (sub.text) {
          slide.addText(sub.text, {
          // 与 fitBlock 的有效宽高一致，避免 PowerPoint 默认内边距造成额外换行。
          margin: 0,
            x: bandX,
            y: subY,
            w: bandW,
            h: sub.height + 0.04,
            fontSize: sub.size,
            color: ink.body,
            fontFace: FACES.body,
            valign: 'top',
            lineSpacingMultiple: 1.25,
          });
        }
      }
    }

    if (overflowTexts.size > 0) {
      slide.addText('超出文字的全文见后续页', {
        x: MARGIN, y: SLIDE_H - 0.28, w: SLIDE_W - MARGIN * 2, h: 0.18,
        fontSize: 8, fontFace: FACES.body, color: ink.soft, margin: 0, align: 'right',
      });
      appendTextPages(overflowTexts, photo.id, `照片 ${done + 1}`);
    }
    done += 1;
    onProgress?.(done, photos.length);
  }

  // 0.9.0：文件名走统一模板 —— 以前是「照片故事_1699999999999.pptx」，导完根本认不出是哪次
  const fileName = renderFileName({
    template: settings?.fileNameTemplate,
    projectName: project.name,
    format: 'pptx',
    photoCount: photos.length,
  });
  // 0.9.2：阶段分开报 —— 生成 blob、写动效 XML、存盘，任一步失败用户能看出卡在哪
  onStage?.('rendering', '正在生成幻灯片…', `${photos.length + 1 + continuationCount} 页（含封面与 ${continuationCount} 页全文续页）`);
  const blob = (await pptx.write({ outputType: 'blob' })) as Blob;
  // 0.9.1：动效后处理 —— pptxgenjs 没有转场/动画 API，只能拆 zip 改 XML 再打回去
  const motionLevel = settings?.pptMotion ?? DEFAULT_MOTION_LEVEL;
  onStage?.(
    'packing',
    '正在写入放映效果…',
    motionLevel === 'none' ? '按「不动效」导出' : `转场 ${motionLevel === 'cinematic' ? '电影' : '克制'}档，逐页写进 XML`,
  );
  const motioned = await applyPptxMotion(blob, {
    level: motionLevel,
    autoAdvanceSec: settings?.pptAutoAdvanceSec,
    loop: settings?.pptLoop,
  });
  const saved = await saveDocument(motioned, fileName, params.outputDir);

  // 0.8.9：把边排边记的笔记收起来，整理成一份体检单
  const report = buildPptxReport({
    fileName,
    photoCount: photos.length,
    cover: true,
    slideWidthMm: Math.round(SLIDE_W * 25.4),
    slideHeightMm: Math.round(SLIDE_H * 25.4),
    notes: endSlideAudit(),
  });

  return {
    fileName,
    bytes: motioned.size,
    filePath: saved.filePath,
    failedReason: saved.failedReason,
    report,
  };
}
