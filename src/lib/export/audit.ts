// src/lib/export/audit.ts
//
// 0.8.9：导出体检。
//
// 用户要的是「导出来的东西能直接交给设计师」。可尺寸、压页边、被裁掉、
// 空白过半 —— 这些都不是猜出来的，是量出来的：
//   · PDF：Cherry 排版完成后在隐藏窗口里逐个量 DOM（electron/page-audit.cjs）
//   · Word / PPT：我们在渲染时就知道每一页印了哪些块、哪些块因为装不下被让位，
//     以及估算的文字高度（word-grid / pptx 的 audit sink）
// 量到的数字先在本地过一遍规则（能确定的问题不用花模型的钱），
// 再把一份压缩过的「体检单」交给 AI 判「这份稿子像不像成品」。

import type { PhotoBlockId } from './blocks';
import { BLOCK_MAP } from './blocks';

export type ExportAuditFormat = 'pdf' | 'docx' | 'pptx';

export type AuditLevel = 'bad' | 'warn' | 'info';

export interface AuditIssue {
  level: AuditLevel;
  /** 第几页（1 起）；整份文档级别的问题不填 */
  page?: number;
  message: string;
}

export type PageKind = 'cover' | 'overview' | 'chapter' | 'figure' | 'prose' | 'blank' | 'slide';

export interface PageAudit {
  /** 1 起 */
  page: number;
  kind: PageKind;
  /** 这一页印了哪些块（中文名，已去重保序） */
  blocks?: string[];
  /** 因为装不下被让位的块（中文名）—— Word 特有 */
  dropped?: string[];
  /** 内容占版心的比例，1 = 满版；undefined 表示没量到 */
  fill?: number;
  /** 版心底部的空白，mm */
  bottomGapMm?: number;
  /** 有多少块压出版心（PDF 实测） */
  outside?: number;
  /** 最大溢出多少 mm */
  overflowMm?: number;
  /**
   * 1.0.0.1：页码、页眉这类浮动部件压出**纸面**的处数。
   * 和 outside 分开记 —— 它们本来就排在页边距里，压到版心外是设计如此，
   * 压到纸外才是问题。混在一起会让每一页都报「压出页边 14mm」。
   */
  floatOutside?: number;
  /** 浮动部件最大压出纸面多少 mm */
  floatOverflowMm?: number;
  /** 被父级裁掉的块数（PDF 实测） */
  clipped?: number;
  /** 互相压住的块数（PDF 实测） */
  overlaps?: number;
  chars?: number;
  images?: number;
  /** 人在看之前就能看懂的一句描述，例如「图占 78% 宽，文字只有 3 行」 */
  note?: string;
}

export interface AuditTotals {
  outside: number;
  overflowMm: number;
  /**
   * 1.0.0.1：浮动部件（页码、页眉）压出**纸面**的处数。
   * 它们排在页边距里不算问题，压到纸外才会被印不出来，所以单独一栏。
   */
  floatOutside: number;
  floatOverflowMm: number;
  clipped: number;
  overlaps: number;
  /** 被让位的块总次数 */
  dropped: number;
  /** 偏空的照片页数（fill < 0.55） */
  sparse: number;
  /** 挤得太满的照片页数（fill > 1.02）：字贴到版心边线，印出来像没排完 */
  overfull: number;
  /** 空页数 */
  empty: number;
}

export interface ExportAuditReport {
  format: ExportAuditFormat;
  fileName: string;
  pageCount: number;
  /** 0 表示没量到（Word/PPT 是按计划推出来的） */
  pageWidthMm: number;
  pageHeightMm: number;
  /** 这一份理论上应该有多少页（用来抓「多出孤儿页」） */
  expectedPages?: number;
  photoCount: number;
  pages: PageAudit[];
  totals: AuditTotals;
  /** 本地规则已经能确定的问题 */
  localIssues: AuditIssue[];
}

/* ------------------------------ 块名 ------------------------------ */

export function blockNames(ids: PhotoBlockId[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const label = BLOCK_MAP[id]?.label ?? id;
    if (seen.has(label)) continue;
    seen.add(label);
    out.push(label);
  }
  return out;
}

/* ---------------------------- Word 收集器 ---------------------------- */

export interface WordPageNote {
  photoId: string;
  /** 这一页印出来的块（顺序即版面顺序） */
  blocks: PhotoBlockId[];
  /** 空间不够被让位的块 */
  dropped: PhotoBlockId[];
  imageHeightCm: number;
  textHeightCm: number;
  contentHeightCm: number;
}

/**
 * Word 侧不用再解析 docx —— 渲染的时候就是我们知道每一页印了什么。
 * 用一个模块级收集器：exporter 在 buildDocument 前后 begin/end。
 */
let wordNotes: WordPageNote[] | null = null;

export function beginWordAudit(): void {
  wordNotes = [];
}

export function recordWordPage(note: WordPageNote): void {
  if (wordNotes) wordNotes.push(note);
}

export function endWordAudit(): WordPageNote[] {
  const notes = wordNotes ?? [];
  wordNotes = null;
  return notes;
}

/* ---------------------------- PPT 收集器 ---------------------------- */

export interface SlideNote {
  photoId: string;
  note?: string;
  blocks: PhotoBlockId[];
  dropped: PhotoBlockId[];
  /** 文字框占整页面积的比例（估算） */
  fill: number;
}

let slideNotes: SlideNote[] | null = null;

export function beginSlideAudit(): void {
  slideNotes = [];
}

export function recordSlide(note: SlideNote): void {
  if (slideNotes) slideNotes.push(note);
}

export function endSlideAudit(): SlideNote[] {
  const notes = slideNotes ?? [];
  slideNotes = null;
  return notes;
}

/* ------------------------------ 组装 ------------------------------ */

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

function emptyTotals(): AuditTotals {
  return {
    outside: 0,
    overflowMm: 0,
    floatOutside: 0,
    floatOverflowMm: 0,
    clipped: 0,
    overlaps: 0,
    dropped: 0,
    sparse: 0,
    overfull: 0,
    empty: 0,
  };
}

export function buildDocxReport(input: {
  fileName: string;
  photoCount: number;
  /** 正文之前的页（封面 / 总览 / 章节扉页 / 卷首语），按实际顺序给 */
  front: PageKind[];
  notes: WordPageNote[];
}): ExportAuditReport {
  const pages: PageAudit[] = [];
  let page = 0;

  for (const kind of input.front) {
    page += 1;
    pages.push({
      page,
      kind,
      note:
        kind === 'cover'
          ? '封面'
          : kind === 'overview'
            ? '总览：缩略图方阵'
            : kind === 'chapter'
              ? '章节扉页'
              : kind === 'prose'
                ? '卷首语'
                : '空页',
    });
  }

  const totals = emptyTotals();

  for (const note of input.notes) {
    page += 1;
    const fill = clamp(
      (note.imageHeightCm + note.textHeightCm) / Math.max(1, note.contentHeightCm),
      0,
      1.5,
    );
    totals.dropped += note.dropped.length;
    if (fill < 0.55) totals.sparse += 1;
    pages.push({
      page,
      kind: 'figure',
      blocks: blockNames(note.blocks),
      dropped: note.dropped.length > 0 ? blockNames(note.dropped) : undefined,
      fill: Math.round(fill * 100) / 100,
      note:
        '图 ' +
        Math.round(note.imageHeightCm * 10) / 10 +
        'cm + 文字 ' +
        Math.round(note.textHeightCm * 10) / 10 +
        'cm / 版心 ' +
        Math.round(note.contentHeightCm * 10) / 10 +
        'cm',
    });
  }

  const report: ExportAuditReport = {
    format: 'docx',
    fileName: input.fileName,
    pageCount: pages.length,
    pageWidthMm: 210,
    pageHeightMm: 297,
    photoCount: input.photoCount,
    pages,
    totals,
    localIssues: [],
  };
  report.localIssues = collectLocalIssues(report);
  return report;
}

export function buildPptxReport(input: {
  fileName: string;
  photoCount: number;
  slideWidthMm?: number;
  slideHeightMm?: number;
  cover: boolean;
  notes: SlideNote[];
}): ExportAuditReport {
  const pages: PageAudit[] = [];
  let page = 0;
  if (input.cover) {
    page += 1;
    pages.push({ page, kind: 'cover', note: '封面' });
  }

  const totals = emptyTotals();
  for (const note of input.notes) {
    page += 1;
    totals.dropped += note.dropped.length;
    if (note.fill < 0.55) totals.sparse += 1;
    pages.push({
      page,
      kind: 'slide',
      blocks: blockNames(note.blocks),
      dropped: note.dropped.length > 0 ? blockNames(note.dropped) : undefined,
      fill: Math.round(note.fill * 100) / 100,
      note: note.note,
    });
  }

  const report: ExportAuditReport = {
    format: 'pptx',
    fileName: input.fileName,
    pageCount: pages.length,
    pageWidthMm: input.slideWidthMm ?? 338,
    pageHeightMm: input.slideHeightMm ?? 190,
    photoCount: input.photoCount,
    pages,
    totals,
    localIssues: [],
  };
  report.localIssues = collectLocalIssues(report);
  return report;
}

/** electron 量出来的 PDF 指标 */
export interface MeasuredPage {
  kind: string;
  blocks: number;
  images: number;
  chars: number;
  fill: number;
  bottomGapMm: number;
  outside: number;
  overflowMm: number;
  /** 1.0.0.1：浮动部件（页码/页眉）压出纸面的处数，缺省按 0 处理 */
  floatOutside?: number;
  /** 1.0.0.1：浮动部件最大压出纸面多少 mm */
  floatOverflowMm?: number;
  clipped: number;
  overlaps: number;
}

export interface MeasuredDocument {
  pageCount: number;
  pageWidthMm: number;
  pageHeightMm: number;
  pages: MeasuredPage[];
}

const KIND_MAP: Record<string, PageKind> = {
  cover: 'cover',
  overview: 'overview',
  chapter: 'chapter',
  figure: 'figure',
  prose: 'prose',
  blank: 'blank',
  page: 'figure',
};

export function buildPdfReport(input: {
  fileName: string;
  photoCount: number;
  measured: MeasuredDocument;
}): ExportAuditReport {
  const totals = emptyTotals();
  const pages: PageAudit[] = input.measured.pages.map((measured, index) => {
    const kind = KIND_MAP[measured.kind] ?? 'figure';
    // 1.0.0.1：页边距里的页码、页眉压出**版心**是设计如此（手机端同一个坑：
    // 页码 bottom:8mm / right:22mm 被当成压边 14mm，于是每一页 fill 都 >1、全都 overfull）。
    // 它们只在压出**纸面**时才算问题，所以单独累计到 floatOutside。
    totals.outside += measured.outside;
    totals.floatOutside += measured.floatOutside ?? 0;
    totals.floatOverflowMm = Math.max(totals.floatOverflowMm, measured.floatOverflowMm ?? 0);
    totals.clipped += measured.clipped;
    totals.overlaps += measured.overlaps;
    totals.overflowMm = Math.max(totals.overflowMm, measured.overflowMm);
    if (kind === 'figure' && measured.fill < 0.55) totals.sparse += 1;
    // 0.9.0：另一头也报 —— 排得太满时字几乎贴到版心边线，印出来会像「没排完」，
    // 而以前只有「太松」这一侧有提示，太挤的页反而是静默通过的。
    if (kind === 'figure' && measured.fill > 1.02) totals.overfull += 1;
    if (measured.blocks === 0 && kind !== 'blank') totals.empty += 1;
    return {
      page: index + 1,
      kind,
      fill: Math.round(measured.fill * 100) / 100,
      bottomGapMm: measured.bottomGapMm,
      outside: measured.outside,
      overflowMm: measured.overflowMm,
      floatOutside: measured.floatOutside ?? 0,
      floatOverflowMm: measured.floatOverflowMm ?? 0,
      clipped: measured.clipped,
      overlaps: measured.overlaps,
      chars: measured.chars,
      images: measured.images,
    };
  });

  const report: ExportAuditReport = {
    format: 'pdf',
    fileName: input.fileName,
    pageCount: input.measured.pageCount,
    pageWidthMm: input.measured.pageWidthMm,
    pageHeightMm: input.measured.pageHeightMm,
    photoCount: input.photoCount,
    pages,
    totals,
    localIssues: [],
  };
  report.localIssues = collectLocalIssues(report);
  return report;
}

/* ---------------------------- 本地规则 ---------------------------- */

/**
 * 能靠数字确定的问题不花钱问模型。
 * 阈值都是「肉眼一眼就能看出不对」的量级，避免把正常留白报成问题。
 */
export function collectLocalIssues(report: ExportAuditReport): AuditIssue[] {
  const issues: AuditIssue[] = [];
  const t = report.totals;

  if (t.outside > 0) {
    issues.push({
      level: 'bad',
      message:
        '有 ' +
        t.outside +
        ' 处内容压出了页边（最多 ' +
        t.overflowMm +
        'mm），打印会被裁掉或挤到纸外',
    });
  }
  if (t.floatOutside > 0) {
    issues.push({
      level: 'warn',
      message:
        '有 ' +
        t.floatOutside +
        ' 处页码/页眉压出了纸面（最多 ' +
        t.floatOverflowMm +
        'mm），打印时会被切掉',
    });
  }
  if (t.overlaps > 0) {
    issues.push({ level: 'bad', message: '有 ' + t.overlaps + ' 处文字/图片互相压住' });
  }
  if (t.clipped > 0) {
    issues.push({ level: 'bad', message: '有 ' + t.clipped + ' 处内容被容器裁掉了尾部' });
  }
  if (t.empty > 0) {
    issues.push({ level: 'bad', message: '有 ' + t.empty + ' 页几乎是空白的' });
  }

  for (const page of report.pages) {
    if (page.dropped && page.dropped.length > 0) {
      issues.push({
        level: 'warn',
        page: page.page,
        message: '第 ' + page.page + ' 页空间不够，省略了：' + page.dropped.join('、'),
      });
    }
  }

  if (t.sparse > 0 && report.photoCount > 0) {
    issues.push({
      level: 'warn',
      message: '有 ' + t.sparse + ' 页版心只用了不到一半，翻起来会显得空',
    });
  }

  // 0.9.0：另一头也提示一次。以前只查「太空」，排到贴边的页静默通过，
  // 但那种页印出来字压着版心边线，翻起来像排坏了。
  if (t.overfull > 0 && report.photoCount > 0) {
    issues.push({
      level: 'warn',
      message: '有 ' + t.overfull + ' 页内容接近撑满版心，建议留一点空白',
    });
  }

  const expected = report.expectedPages;
  if (typeof expected === 'number' && expected > 0 && report.pageCount > expected) {
    issues.push({
      level: 'warn',
      message:
        '比计划多出 ' + (report.pageCount - expected) + ' 页，通常意味着某页内容溢出了',
    });
  }

  return issues;
}

/* --------------------------- 给 AI 的体检单 --------------------------- */

const LEVEL_LABEL: Record<AuditLevel, string> = { bad: '严重', warn: '可改进', info: '提示' };

/**
 * 压缩成一份模型看得懂的体检单。
 * 只给「有意义的页」：照片页给块清单与占版比例，空白/封面/总览一句话带过。
 * 控制在 ~3000 字以内 —— 一次核查的花费要能让用户接受。
 */
export function formatAuditForAi(report: ExportAuditReport, limit = 40): string {
  const formatName =
    report.format === 'pdf' ? 'PDF（印刷稿）' : report.format === 'docx' ? 'Word 文档' : 'PPT 幻灯片';

  const lines: string[] = [];
  lines.push('导出格式：' + formatName);
  lines.push(
    '共 ' + report.pageCount + ' 页；照片 ' + report.photoCount + ' 张' +
      (report.pageWidthMm > 0
        ? '；纸面 ' + report.pageWidthMm + '×' + report.pageHeightMm + 'mm'
        : ''),
  );

  if (report.localIssues.length > 0) {
    lines.push('');
    lines.push('本地量出来的硬指标问题：');
    for (const issue of report.localIssues) {
      lines.push('- [' + LEVEL_LABEL[issue.level] + '] ' + issue.message);
    }
  }

  lines.push('');
  lines.push('逐页（只列照片页与异常页）：');
  let listed = 0;
  let skipped = 0;
  for (const page of report.pages) {
    const interesting =
      page.kind === 'figure' ||
      page.kind === 'slide' ||
      (page.outside ?? 0) > 0 ||
      (page.clipped ?? 0) > 0 ||
      (page.overlaps ?? 0) > 0 ||
      (page.dropped?.length ?? 0) > 0 ||
      (page.fill ?? 1) < 0.5;
    if (!interesting) {
      skipped += 1;
      continue;
    }
    if (listed >= limit) {
      skipped += 1;
      continue;
    }
    listed += 1;

    const bits: string[] = ['第' + page.page + '页'];
    bits.push(page.kind === 'slide' ? '幻灯片' : '照片');
    if (page.blocks && page.blocks.length > 0) bits.push('印：' + page.blocks.join('/'));
    if (page.dropped && page.dropped.length > 0) bits.push('省略：' + page.dropped.join('/'));
    if (typeof page.fill === 'number') bits.push('占版心 ' + Math.round(page.fill * 100) + '%');
    if (typeof page.bottomGapMm === 'number' && page.bottomGapMm > 0) {
      bits.push('页底空 ' + page.bottomGapMm + 'mm');
    }
    if ((page.outside ?? 0) > 0) bits.push('压出页边 ' + page.outside + ' 处');
    if ((page.overlaps ?? 0) > 0) bits.push('互相压住 ' + page.overlaps + ' 处');
    if ((page.clipped ?? 0) > 0) bits.push('被裁 ' + page.clipped + ' 处');
    if (page.note) bits.push(page.note);
    lines.push('- ' + bits.join('，'));
  }
  if (skipped > 0) lines.push('- …另有 ' + skipped + ' 页正常，未列出');

  return lines.join('\n');
}
