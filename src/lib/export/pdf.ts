// src/lib/export/pdf.ts
'use client';

// 导出 PDF：先生成排版好的 HTML，交由 Electron 的 Chromium 打印成矢量 PDF。
// 非桌面环境（浏览器里跑 dev）时退化为打开打印窗口，用系统「另存为 PDF」。
//
// 0.5.4 打印改版：
// - 纸张跟设置走（A4 / A5）、支持横向、页边距与装订线由主进程传给 printToPDF，
//   不再把 @page 写死成 A4 + default margin（那样设置里的选项在 PDF 里全失效）；
// - 补上总览页与章节扉页，与 Word 版的成书结构一致；
// - 「评分卡与解读」开关同样生效，关掉后每页只有图 / 图注 / 正文 / 拍摄手法。
//
// 0.6.0 积木排版：
// - 有 `settings.grid`（用户在画布上摆过积木）时，照片页交给 pdf-grid.ts 用
//   position:absolute 按 12 列 × 24 行的网格画，位置就是用户摆的位置；
// - 没有 grid 的老项目继续走下面的竖排实现（板块顺序 + 段落流），版式不变。
//   两条路的规划都来自 src/lib/export/layout.ts 的 planLayoutPage，不会各算一套。

import { AssetRepository } from '@/lib/db';
import { padForBook } from '@/lib/book/signature';
import { formatCamera, formatExifLine } from '@/lib/image/exif';
import { formatDate } from '@/lib/utils';
import type { ExportSettings, ExportStage, Photo, Project, Technique } from '@/types/domain';

import { resolveBlocks } from './blocks';
import { applyFrame } from './frame';
import { renderFileName } from './file-name';
import { encodeImageForDocx } from './image-encode';
import { tidyParam } from './params';
import { overviewCropMode } from './overview';
import { GRID_HEADING_RESERVE_CM, buildGridPhotoPage } from './pdf-grid';
import { exportContentCm, exportContentHeightCm, exportMarginCm } from './metrics';
import { HEAD_FONT_CSS, bodyFontOption, headFontOption, normalizeExportSettings, paperTintOption } from './bookStyle';
import { withEdition } from './edition';
import { buildPdfReport, type ExportAuditReport } from './audit';
import {
  FOLIO_TOTAL_TOKEN,
  folioText,
  type PageEnv,
  designCss,
  renderChapterPage,
  renderFigurePage,
} from './pdf-design';
import { makeFont, measureLines, singleLineWidthMm, PT_TO_MM } from './text-measure';
import { looksLikeChapterNumber, pageStyle } from './typography';

interface Candidate {
  photo: Photo;
  dataUrl: string | null;
}

// 0.6.3：纸张尺寸、边距、版心宽高一律来自 metrics.ts 与 wordLayout.ts 的 WORD_PAPER，
// 这里不再维护第二套常量 —— 以前 PDF 用 12/18/26mm、Word 用 16/22/30mm，
// 同一份稿子在两个格式里版心宽度差 8mm，右侧内容自然顶出纸边。

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toDataUrl(bytes: Uint8Array, mime = 'image/jpeg'): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + chunk)) as unknown as number[],
    );
  }
  return 'data:' + mime + ';base64,' + btoa(binary);
}

const TECH_LABELS: { key: keyof Technique; label: string }[] = [
  { key: 'composition', label: '构图' },
  { key: 'lighting', label: '光线' },
  { key: 'color', label: '色彩' },
  { key: 'lens', label: '镜头' },
  { key: 'post', label: '后期' },
];



/**
 * 单行文字适配：按真实字宽逐步砍字并补「…」，保证整行一定排得进给定宽度。
 * 总览页缩略图下面那行标题用 —— 以前靠 `white-space:nowrap + text-overflow:ellipsis`，
 * 英文长单词会被从中间切掉且看不出被切，现在改成先量再缩，省略号是唯一的截断痕迹。
 */
function fitOneLine(text: string, widthMm: number, familyCss: string, sizePt: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || widthMm <= 0) return clean;
  const font = makeFont(familyCss, sizePt, sizePt * 1.45);
  if (singleLineWidthMm(clean, font) <= widthMm) return clean;
  const chars = Array.from(clean);
  let lo = 0;
  let hi = chars.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (singleLineWidthMm(chars.slice(0, mid).join('') + '…', font) <= widthMm) lo = mid;
    else hi = mid - 1;
  }
  return chars.slice(0, lo).join('') + '…';
}

/**
 * 紧凑章头（`.chapter-inline`）在版心里实际占掉的高度（cm）。
 *
 * 章头是下面这段 HTML 自己拼的，高度由 CSS 决定（padding-top 2mm / 10px 外边距 /
 * 10pt 章号 / 17pt 章名 / 34mm 短横线 / 6mm 下边距）。这里逐项照着算，章名和章注
 * 都按真实字宽折行 —— 估少了，同一页的网格页会被整体顶到下一页，前一页只印着章头
 * （用户看到的「白页」）；估多了，又多出一块莫名其妙的留白。
 */
function inlineHeadingHeightCm(title: string, note: string | undefined, contentWmm: number): number {
  const pxMm = 25.4 / 96; // CSS px → mm
  const lineMm = (pt: number): number => pt * 1.7 * PT_TO_MM;
  let h = 2; // .chapter-inline { padding-top: 2mm }
  // 0.8.5：章名本身就是章号时，章头里不再印那一行小字章号，别再给它留高度
  if (!looksLikeChapterNumber(title)) h += lineMm(10); // .chapter-no 10pt / 1.7
  const nameLines = Math.max(1, measureLines(title, contentWmm, makeFont(HEAD_FONT_CSS, 17, 17 * 1.7, 600, 0.04)));
  h += 10 * pxMm + nameLines * lineMm(17); // .chapter-name { margin-top:10px; font-size:17pt }
  if (note) {
    const noteLines = Math.max(1, measureLines(note, contentWmm, makeFont(HEAD_FONT_CSS, 11, 11 * 1.7)));
    h += 10 * pxMm + noteLines * lineMm(11); // .chapter-note { margin-top:10px; font-size:11pt }
  }
  h += 28 * pxMm + pxMm; // .rule.short { height:1px; margin:14px auto }
  h += 6; // .chapter-inline { margin-bottom: 6mm }
  return h / 10 + 0.2; // 上面全按 mm 累加，转成 cm；0.2cm 安全余量：宁可让网格页矮一点，也不能被顶到下一页
}

export interface ExportPdfParams {
  project: Project;
  photos: Photo[];
  settings: ExportSettings;
  /** 0.5.4：编排里的章节（有就按章节顺序排版并插扉页） */
  chapters?: { id: string; title: string; note: string; photoIds: string[] }[];
  onProgress?: (done: number, total: number) => void;
  /**
   * 0.9.2：真实阶段。以前 PDF 只报「第 N/M 张」，用户看到进度条 100% 之后
   * 还要干等主进程生成 PDF，不知道卡在哪。现在准备/排版/落盘分别报一次。
   */
  onStage?: (stage: ExportStage, message: string, detail?: string) => void;
  /** 0.5.4：固定导出目录（给了就不弹保存框） */
  outputDir?: string;
}

interface Layout {
  paper: 'a4' | 'a5';
  landscape: boolean;
  marginMm: number;
  gutterMm: number;
  contentW: number;
  contentH: number;
}

function resolveLayout(settings: ExportSettings): Layout {
  const paper = settings.paperSize === 'a5' ? 'a5' : 'a4';
  const landscape = settings.orientation === 'landscape';
  const marginMm = exportMarginCm(settings) * 10;
  /**
   * 0.6.3 修：以前这里用的是自己那套 12/18/26mm 边距、并把 settings.gutter（单位是 cm）
   * 当 mm 用，于是 PDF 的版心比 Word 宽 8mm，积木按 16.6cm 摆、页面按 17.4cm 画，
   * 右栏文字就顶到纸边甚至被裁。现在版心宽高**只来自 metrics.ts**，与 Word 完全同一套。
   */
  const gutterMm = (settings.gutter ?? 0) * 10;
  const contentW = exportContentCm(settings) * 10;
  const contentH = exportContentHeightCm(settings) * 10;
  return { paper, landscape, marginMm, gutterMm, contentW, contentH };
}

/** 按章节重排照片；没有编排就按原顺序 */
function orderPhotos(
  photos: Photo[],
  chapters: ExportPdfParams['chapters'],
): { chapters: { title: string; note: string; photos: Photo[] }[]; rest: Photo[] } {
  if (!chapters || chapters.length === 0) return { chapters: [], rest: photos };
  const byId = new Map(photos.map((p) => [p.id, p]));
  const used = new Set<string>();
  const groups = chapters.map((chapter) => {
    const picked: Photo[] = [];
    for (const id of chapter.photoIds) {
      const photo = byId.get(id);
      if (!photo || used.has(id)) continue;
      used.add(id);
      picked.push(photo);
    }
    return { title: chapter.title, note: chapter.note, photos: picked };
  });
  return { chapters: groups, rest: photos.filter((p) => !used.has(p.id)) };
}

/** 构建整册 HTML（打印用）。0.6.0 起导出给打印/预览/自测脚本用。 */
export async function buildAlbumHtml(params: ExportPdfParams): Promise<string> {
  const { project, photos, onProgress, onStage } = params;
  // 0.6.3：相框已经把机型/参数烧进图片时不再重复印；字体与纸色统一从 bookStyle 取
  // 0.8.8：这次导出用的版面 = 用户在「排版台 · PDF」里存的那一份
  const settings = withEdition(normalizeExportSettings(params.settings), 'pdf');
  const bodyFont = bodyFontOption(settings.bodyFont);
  const headFont = headFontOption(settings.headFont);
  const tint = paperTintOption(settings.paper);
  const edge =
    settings.imageQuality === 'ultra' ? 2000 : settings.imageQuality === 'high' ? 1500 : 1000;
  const layout = resolveLayout(settings);

  const encoded = new Map<string, { url: string; w: number; h: number } | null>();
  // 总览页单独用 400px 缩略图：直接复用大图会让整份 PDF 里每张照片被嵌两遍
  const thumbs = new Map<string, string | null>();
  onStage?.('collecting', `正在准备 ${photos.length} 张照片…`, '按导出精度重编码，套相框与水印');
  let done = 0;
  for (const photo of photos) {
    let dataUrl: string | null = null;
    let dims: { w: number; h: number } | null = null;
    let thumbUrl: string | null = null;
    try {
      const asset = await AssetRepository.get(photo.id, 'doc');
      if (asset) {
        const framed =
          settings.frame === 'none' && !settings.watermark
            ? asset.blob
            : await applyFrame(asset.blob, {
                style: settings.frame ?? 'none',
                watermark: settings.watermark,
                device: settings.watermarkText,
                author: settings.watermarkAuthor,
                params: photo.analysis?.params,
              });
        const out = await encodeImageForDocx(
          framed,
          edge,
          framed === asset.blob ? photo.id : photo.id + ':frame',
        );
        dataUrl = toDataUrl(out.data);
        // 0.6.4：新版式按原始宽高比算图框，所以这里把像素尺寸一起带上
        dims = { w: out.width, h: out.height };
        if (settings.includeOverview) {
          // 1.0.0.1：与 Word 同一开关 —— cover 裁 3:2 保持图墙整齐，contain 保留原画幅
          const thumbAspect = overviewCropMode(settings) === 'cover' ? 3 / 2 : undefined;
          const small = await encodeImageForDocx(
            framed,
            400,
            (framed === asset.blob ? photo.id : photo.id + ':frame') + ':thumb',
            thumbAspect,
          );
          thumbUrl = toDataUrl(small.data);
        }
      }
    } catch {
      dataUrl = null;
      thumbUrl = null;
    }
    encoded.set(photo.id, dataUrl ? { url: dataUrl, w: dims?.w ?? 3, h: dims?.h ?? 2 } : null);
    thumbs.set(photo.id, thumbUrl);
    done += 1;
    onProgress?.(done, photos.length);
  }
  // 0.9.2：图片就绪 → 开始排版。这一步在 30 张的册子上要几秒，以前一直显示「准备第 30/30 张」不动。
  onStage?.('rendering', '正在排版…', '按版心逐页量字，撑满每页剩下的空间');

  const items = (list: Photo[]): Candidate[] =>
    list.map((photo) => ({ photo, dataUrl: encoded.get(photo.id)?.url ?? null }));

  // 0.5.7：PDF 与 Word 共用同一套「板块」顺序（src/lib/export/blocks.ts）。
  // 用户把「点评」拖到图上面，PDF 里也得在图上面。
  const blocks = resolveBlocks(settings);

  /**
   * 0.6.0：这一册是不是「积木版式」。判据与 Word 侧（document.ts）一致：
   * 只要 settings.grid 里真的摆了积木、且没有被 useGrid:false 关掉，就按画布绝对定位来画。
   */
  /**
   * 0.6.4：默认走新版式（按摄影书排的照片页）。
   * 只有「用户在排版台按过保存」（applyLayout 会写 useGrid:true）才走积木绝对定位。
   * 0.6.0–0.6.3 的判据是「有 grid 就走积木」，于是老项目里测试留下的 grid
   * 把每一页都顶成了绝对定位，新版式根本轮不到 —— 用户看到的就是那个散乱的版面。
   */
  const hasGridItems = Boolean(settings.grid && Array.isArray(settings.grid.items) && settings.grid.items.length > 0);
  const useGrid = hasGridItems && settings.useCanvas === true;

  // 0.6.4：整本书共用的排版环境（字号层级/纸色/字体/版心），所有照片页都从这里取
  const baseStyle = pageStyle(settings.pageStyle);
  const style =
    settings.photoRadius != null && Number.isFinite(settings.photoRadius)
      ? { ...baseStyle, photo: { ...baseStyle.photo, radiusMm: settings.photoRadius } }
      : baseStyle;
  const env: PageEnv = {
    style,
    tint,
    contentW: layout.contentW,
    contentH: layout.contentH,
    serifCss: bodyFont.css,
    sansCss: headFont.css,
  };
  /**
   * 0.9.0：页码改成「N / 总页数」，编号按**物理顺序**走 —— 封面算第 1 张（只是不印
   * 页脚），总览第 2 张，卷首语接着数，照片页紧随其后。
   * 以前只有照片页有编号、从 1 开始，总览和卷首语是空的，翻到中间数字就对不上；
   * 也不能「封面不计、正文从 1 起」却把总数算上封面，那样最后一页会印成 21 / 22。
   */
  const hasOverviewPage = Boolean(settings.includeOverview);
  const hasPrefacePage = Boolean(settings.preface && settings.preface.trim());
  const frontPages = (hasOverviewPage ? 1 : 0) + (hasPrefacePage ? 1 : 0);
  const coverCount = settings.includeCover ? 1 : 0;
  /** 书籍内连续页码：第一张照片页 = 封面 + 前置页数 + 1 */
  let folioSeq = coverCount + frontPages;

  const photoSection = (
    { photo, dataUrl }: Candidate,
    index: number,
    noBreak = false,
    headingReserveCm = GRID_HEADING_RESERVE_CM,
    chapter?: { no: number; title: string; note?: string },
  ): string => {
    // 积木版：几何、字号、截断全由 planPageBands 决定（0.8.4 改成行带排版），
    // 这里只负责把格子画出来。把真实像素宽高传进去，横构图的照片才知道自己能长多高。
    if (useGrid) {
      const dims = encoded.get(photo.id);
      folioSeq += 1;
      return buildGridPhotoPage({
        photo,
        index,
        dataUrl,
        settings,
        contentCm: layout.contentW / 10,
        contentHeightCm: layout.contentH / 10,
        reservedCm: noBreak ? headingReserveCm : 0,
        breakBefore: !noBreak,
        imgW: dims?.w,
        imgH: dims?.h,
        pageNo: folioSeq,
      });
    }

    // 0.6.4 新版式：一页一张、左边线统一、页码在页脚，装不下的整块让位（绝不切字）。
    const a = photo.status === 'success' ? photo.analysis : undefined;
    const dims = encoded.get(photo.id);
    folioSeq += 1;

    const paramLine = a?.params
      ? [
          tidyParam(a.params.shutter, 'shutter'),
          tidyParam(a.params.aperture, 'aperture'),
          tidyParam(a.params.iso, 'iso'),
          tidyParam(a.params.focalLength, 'focal'),
        ]
          .filter((v) => v)
          // 分隔点用不换行空格黏在前一项上：否则窄图注会把「·」甩到下一行行首
          .join('\u00a0·　')
      : '';
    const exifLine = photo.exif
      ? [formatCamera(photo.exif), formatExifLine(photo.exif)].filter(Boolean).join('\u00a0·　')
      : '';
    const capStyle = settings.captionStyle ?? 'title';
    // 图注里那一行参数：按用户的图注口径给，没参数就退回 EXIF（相框已烧参数时这里已为空）
    const specLine =
      capStyle === 'title' ? undefined : paramLine || exifLine || undefined;

    const technique =
      blocks.includes('technique') && a
        ? TECH_LABELS.filter(({ key }) => a.technique[key] && a.technique[key].trim()).map(
            ({ key, label }) => ({ label, text: (a.technique[key] ?? '').trim() }),
          )
        : [];

    const score = blocks.includes('score') && a?.score
      ? {
          overall: a.score.overall,
          parts: [
            ['构图', a.score.breakdown.composition],
            ['光线', a.score.breakdown.lighting],
            ['调色', a.score.breakdown.color],
            ['主体', a.score.breakdown.subject],
            ['时机', a.score.breakdown.timing],
            ['技术', a.score.breakdown.technique],
          ] as [string, number][],
        }
      : undefined;

    return renderFigurePage({
      env,
      pageNo: folioSeq,
      index,
      chapter,
      url: dataUrl,
      imgW: dims?.w ?? 3,
      imgH: dims?.h ?? 2,
      title: (a?.title || photo.fileName || '').trim(),
      story: blocks.includes('story') ? a?.story : undefined,
      specLine,
      technique,
      score,
      tags: blocks.includes('tags') ? a?.tags : undefined,
      mood: blocks.includes('mood') ? a?.mood : undefined,
    });
  };

  const { chapters, rest } = orderPhotos(photos, params.chapters);

  // 章节扉页 + 每章的照片；章节外剩余照片接在最后（不丢片）
  let order = 0;
  const bodyParts: string[] = [];
  chapters.forEach((chapter, chapterIndex) => {
    if (chapter.photos.length === 0) return;
    // 与 Word 口径一致：≤3 张的小章节用「紧凑章头」压在同一页顶端，
    // 只有照片够多的章节才单独占一页扉页（否则短的书会被扉页切碎）。
    const single = chapter.photos.length <= 3;
    const chapterInfo = {
      no: chapterIndex + 1,
      title: (chapter.title || '未命名章节').trim(),
      note: chapter.note?.trim() || undefined,
    };
    // 0.8.5：积木版不再把章头单独印成一页。
    // 原来 useGrid 分支给每个章节 push 一个 <section class="page chapter-inline">，
    // 而 .page 自带 break-before —— 每一章就独占一页，整页只剩「第 01 章 7月15日」。
    // 用户的原话是「我都没勾日期，它就是把日期单独做出了一页」。积木版的画面完全由
    // 画布决定（planCanvasPage 直接照抄排版台的格子），章头插进来只会打断它，所以不印。
    // 0.9.0：扉页不再是「章号 + 章名 + 一条细线」三样东西。
    // 带一张本章第一张照片的小图（就用总览那批 400px 3:2 缩略图，不再重复嵌图），
    // 图下标「共 N 张 · 起止日期」。翻到这一页就知道接下来要看什么、一共多少、哪天拍的。
    const leadPhoto = chapter.photos[0];
    const leadThumb = leadPhoto ? (thumbs.get(leadPhoto.id) ?? undefined) : undefined;
    const stamped = chapter.photos
      .map((p) => p.takenAt)
      .filter((t): t is number => typeof t === 'number' && t > 0)
      .sort((a, b) => a - b);
    const dayOf = (ms: number) => {
      const d = new Date(ms);
      return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
    };
    const dateRange =
      stamped.length === 0
        ? ''
        : stamped.length === 1 || dayOf(stamped[0] as number) === dayOf(stamped[stamped.length - 1] as number)
          ? dayOf(stamped[0] as number)
          : `${dayOf(stamped[0] as number)} — ${dayOf(stamped[stamped.length - 1] as number)}`;
    const chapterMeta = [
      `共 ${chapter.photos.length} 张`,
      dateRange,
    ]
      .filter(Boolean)
      .join('　·　');
    if (!useGrid && !single) {
      // 0.6.4：章扉单独一页（左对齐、上半页留白），照片页再从新的一页开始
      folioSeq += 1;
      bodyParts.push(
        renderChapterPage(
          env,
          { ...chapterInfo, photo: leadThumb, meta: chapterMeta },
          folioSeq,
        ),
      );
    }
    // 章节标题就是日期（用户把章节按拍摄日命名）时，连内联章头也不印：
    // 那种「第 01 章 7月15日」的横线在每一页顶上重复出现，读起来就是一道日期分割线。
    const dateTitle = /^\d{1,2}\s*月\s*\d{1,2}\s*日$/.test(chapterInfo.title);
    chapter.photos.forEach((photo, photoIndex) => {
      order += 1;
      // 单张章节：章头已排在同一页顶端，照片别再另起一页。
      // 积木版还得把章头占的高度让出来；章注可能换行，按实测文字高度累加
      // （让得不够，整页会被推到下一页，前一面只印着章头 —— 白页）。
      const shareHeading = !useGrid && single && !dateTitle && photoIndex === 0;
      const headingReserveCm = inlineHeadingHeightCm(chapterInfo.title, chapterInfo.note, layout.contentW);
      bodyParts.push(
        photoSection(
          items([photo])[0],
          order,
          shareHeading,
          headingReserveCm,
          shareHeading ? chapterInfo : undefined,
        ),
      );
    });
  });
  rest.forEach((photo) => {
    order += 1;
    bodyParts.push(photoSection(items([photo])[0], order));
  });

  // 0.6.3：卷首语与后记。翻开封面的第一段文字决定了读者还看不看下去，
  // 所以只放一个标签、一行标题、一段话，其余全留白。
  const prosePage = (label: string, title: string, body: string, pageNo?: number): string => {
    const paras = body
      .replace(/\r\n/g, '\n')
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `<p>${escapeHtml(line)}</p>`)
      .join('');
    return `<section class="page prose">
      <p class="p-label">${escapeHtml(label)}</p>
      <h2>${escapeHtml(title)}</h2>
      <div class="p-rule"></div>
      <div class="p-body">${paras}</div>
      ${pageNo ? `<p class="pg-folio">${folioText(pageNo)}</p>` : ''}
    </section>`;
  };

  if (settings.preface && settings.preface.trim()) {
    // 卷首语排在总览之后，页码接着总览数下去
    bodyParts.unshift(
      prosePage(
        '写在前面',
        settings.prefaceTitle?.trim() || '写在前面',
        settings.preface,
        coverCount + (hasOverviewPage ? 2 : 1),
      ),
    );
  }
  if (settings.afterword && settings.afterword.trim()) {
    folioSeq += 1;
    bodyParts.push(prosePage('后记', '后记', settings.afterword, folioSeq));
  }

  // 总览页：缩略图墙。列数按张数走（0.8.4）：四张以内用两列大图，
  // 否则三列（以前固定 3 列，两张照片时右半页全空，像没排完）。
  const ovCount = items(photos).length;
  const ovCols = ovCount <= 4 ? 2 : ovCount > 12 ? 4 : 3;
  // 列距与行距用同一把尺：0.9.0 之前列距写死 4mm、行距却被撑到 20mm，
  // 20 张时横着挤成一条、竖着稀成一片，是总览页「略密又略空」的根子。
  const OV_COL_GAP_MM = 4.5;
  // 缩略图下面的标题按真实字宽先量再缩（列宽 = (版心 - 列间距) / 列数）
  const ovCellW = (layout.contentW - (ovCols - 1) * OV_COL_GAP_MM) / ovCols;
  // 图注 = 「序号 + 短标题」：序号占 6mm，剩下的宽度才给标题，超长一律省略成一行
  const ovTitleW = Math.max(8, ovCellW - 7.5);
  // 0.8.9：缩略图墙不能一坨堆在页面顶上、底下空半页（用户原话「半成品的感觉」，
  // 导出体检也量到总览页底部空 57mm、版心只填了 78%）。按张数把行距撑开，
  // 剩下的余量再把整面墙往下沉一半，让上下留白对称。
  const ovRows = Math.max(1, Math.ceil(ovCount / ovCols));
  const ovCellH = ovCellW / 1.5 + 7.4; // 3:2 图 + 图注一行（1.8mm 间距 + 8.5pt 行高）
  const ovHeadH = 20; // CONTENTS / 总览 / 张数 那一行 + 分隔线
  const ovAvailH = layout.contentH - ovHeadH;
  const ovWall = ovRows * ovCellH;
  // 行距最多放到 9mm：行与行靠呼吸感分开，而不是靠一大块空。
  const ovGapMm = ovRows > 1 ? Math.min(9, Math.max(5, (ovAvailH - ovWall) / (ovRows - 1))) : 5;
  const ovWallH = ovWall + (ovRows - 1) * ovGapMm;
  const ovSlack = ovAvailH - ovWallH;
  // 剩下的余量整块居中（以前只有余量 >26mm 才下沉，于是小书贴着页头、大书悬在中间）
  const ovTopPadMm = ovSlack > 8 ? Math.min(46, Math.round(ovSlack * 0.5)) : 0;
  const overview = hasOverviewPage
    ? `<section class="page break ov">
         <div class="ov-head">
           <span class="ov-kicker">CONTENTS</span>
           <h2 class="ov-title">总览</h2>
           <span class="ov-count">${items(photos).length} 张</span>
         </div>
         <div class="ov-grid cols-${ovCols}" style="column-gap:${OV_COL_GAP_MM}mm;row-gap:${ovGapMm.toFixed(1)}mm;margin-top:calc(3mm + ${ovTopPadMm}mm)">
           ${items(photos)
             .map(
               ({ photo }, i) => {
                 const small = thumbs.get(photo.id) ?? null;
                 const ovTitle = fitOneLine(photo.analysis?.title || photo.fileName, ovTitleW, bodyFont.css, 8.5);
                 // 图注只留「序号 + 短标题」，超长省略 —— 总览是索引，不是正文
                 const no = String(i + 1).padStart(2, '0');
                 return `
             <figure class="ov-cell">
               ${small ? `<img src="${small}" alt="">` : '<div class="ov-ph"></div>'}
               <figcaption><b>${no}</b>${escapeHtml(ovTitle)}</figcaption>
             </figure>`;
               },
             )
             .join('')}
         </div>
         <p class="pg-folio">${folioText(coverCount + 1)}</p>
       </section>`
    : '';

  // 0.8.1：印张补页 —— 末尾补 1–3 页空白，把页数凑成 4 的倍数。
  // PDF 没有技术附录（附录只在 Word 里印），所以 hasAppendix 传 false；
  // 页数按预览那套规则估，PDF 里小章节会和图压在同页，估计值最多差一页，不影响装订。
  const padCount = settings.padSignature
    ? padForBook(params.chapters ?? [], {
        flatPhotoCount: photos.length,
        hasCover: settings.includeCover === true,
        hasOverview: settings.includeOverview !== false,
        hasAppendix: false,
      })
    : 0;
  const padPages = Array.from(
    { length: padCount },
    () => '<section class="page blank" style="break-before:page;min-height:1mm"></section>',
  ).join('\n');

  // 0.6.4：封面改成「一张照片 + 下方标题块」的画册排法。
  // 原来只有三行居中文字，白纸上孤零零一行字，打开就像草稿。
  const coverPhoto = photos.find((p) => p.id === project.coverPhotoId) ?? photos[0];
  const coverImg = coverPhoto ? encoded.get(coverPhoto.id) : null;
  const cover = `
    <section class="page cover">
      ${
        coverImg
          ? `<div class="cover-photo"><img src="${coverImg.url}" alt="${escapeHtml(project.name)}"></div>`
          : ''
      }
      <div class="cover-block">
        <p class="cover-kicker">PHOTO&nbsp;STORY</p>
        <h1>${escapeHtml(project.name)}</h1>
        <div class="rule short left"></div>
        <p class="sub">照片故事</p>
        ${settings.showDate === false ? '' : `<p class="meta">${formatDate(new Date())}　·　共 ${photos.length} 张</p>`}
      </div>
    </section>`;

  const figMaxH = Math.round(layout.contentH * 0.46);
  const coverMinH = Math.round(layout.contentH - 12);
  // 0.8.9：封面照片不再写死高度 —— 写死 148mm 时版心 253mm、标题块约 60mm，
  // 底下会剩 40mm 空白（导出体检实测封面底部空 46mm、版心只填 82%）。
  // 现在照片是 flex 子项，标题块高度自然量出来，剩下多少照片就吃多少，
  // 一行字永远贴着纸的下沿，A4 / A5 / 横版都是满的。
  const coverPhotoMinH = Math.max(40, Math.round(layout.contentH * 0.4));
  // 0.8.3：整张纸的尺寸。以前只把纸色刷在「版心」里，四周页边距是打印机的白纸，
  // 于是选了米白/夜色也只看到中间一块色 —— 用户说「我选米白色背景但背景还是白色」。
  // 现在 @page 的边距交给每页自己的 padding，页面盒子铺满整张纸，纸色才能铺满。
  const paperW = Math.round((layout.contentW + layout.marginMm * 2 + layout.gutterMm) * 10) / 10;
  const paperH = Math.round((layout.contentH + layout.marginMm * 2) * 10) / 10;
  const mSide = `${layout.marginMm}mm`;
  const mLeft = `${layout.marginMm + layout.gutterMm}mm`;

  return withFolioTotal(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${escapeHtml(project.name)}</title>
<style>
  /* 0.6.3：纸色与墨色集中成变量，正文/图注/分隔线全部跟着走。
     以前颜色是散落在十几条规则里的字面值，改一处忘一处，几种灰混在一起看着就脏。 */
  :root {
    --paper: ${tint.bg};
    --ink: ${tint.ink};
    --ink-soft: ${tint.inkSoft};
    --line: ${tint.line};
    /* 0.8.4：线条与浅底由墨色混出来，而不是写死 var(--hairline)。
       写在米白纸上时 var(--hairline) 几乎看不见，用户说「有一些方框它都直接不显示、
       没有那种线条框起来的秩序感」——就是这些框在浅纸上糊掉了。 */
    --hairline: color-mix(in srgb, var(--ink) 26%, var(--paper));
    --paper-soft: color-mix(in srgb, var(--ink) 4%, var(--paper));
    --paper-sink: color-mix(in srgb, var(--ink) 7%, var(--paper));
    /* 0.8.3：纸张几何也做成变量，页面盒子与版心共用同一套数字，不会两处写错 */
    --paper-w: ${paperW}mm;
    --paper-h: ${paperH}mm;
    --m-top: ${mSide};
    --m-right: ${mSide};
    --m-bottom: ${mSide};
    --m-left: ${mLeft};
  }
  /* 0.8.3：@page 零边距、整页由 .page/.pg 自己撑满并加内边距。
     这样纸色（含夜色）可以铺到纸边，装订线也仍然只加在左侧。 */
  @page { size: ${layout.paper.toUpperCase()} ${layout.landscape ? 'landscape' : 'portrait'};
    margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin:0; padding:0; background: var(--paper); }
  body { color: var(--ink); background: var(--paper);
    font-family: ${bodyFont.css};
    font-size: 11pt; line-height: 1.7; -webkit-print-color-adjust: exact; }
  /* 每一页 = 一张纸：铺满整张纸、内缩页边距、纸色打底 */
  .page { position: relative; width: var(--paper-w); height: var(--paper-h);
    padding: var(--m-top) var(--m-right) var(--m-bottom) var(--m-left);
    background: var(--paper); break-inside: auto; orphans: 2; widows: 2; }
  /* 0.5.7：一张照片和它的全部文字必须落在同一页，不许被拆成两页 */
  .page.figure-page { break-inside: avoid; }
  /* 总览与卷首语可能超过一页（照片多、文字长），这两类允许自然长高，
     其余页面固定一页高，纸色才能铺满、翻页位置也稳定。 */
  .page.ov, .page.prose { height: auto; min-height: var(--paper-h); }
  /* 总览页：标题在顶、缩略图墙在中间的空白里居中（张数少的时候不再贴着头顶） */
  .page.ov { display:flex; flex-direction:column; }
  .page.break { break-before: page; }
  .page.blank { break-before: page; }
  .cover { display:flex; flex-direction:column; justify-content:flex-start;
    text-align:left; break-inside:avoid; }
  /* 0.8.9：照片吃满剩余高度（flex:1），标题块贴纸底 —— 封面不再「图在上、字在中、下面空一块」 */
  .cover-photo { width:100%; flex:1 1 auto; min-height:${coverPhotoMinH}mm; overflow:hidden; margin:0 0 14mm; }
  .cover-photo img { width:100%; height:100%; object-fit:cover; display:block; }
  .cover-block { display:block; margin-block:auto; }
  .cover-kicker { margin:0 0 6mm; font-size:7.5pt; letter-spacing:.32em; color:var(--ink-soft);
    font-variant-numeric: tabular-nums; }
  .cover h1 { font-size: 27pt; margin: 0; letter-spacing:.02em; line-height:1.25; font-weight:600; }
  .sub { color:#6b6b6b; font-size:12pt; margin:10px 0 0; }
  .meta { color:var(--ink-soft); font-size:10.5pt; margin-top:22px; }
  .rule { width:40mm; height:1px; background:#d8d4cc; margin:12px auto 18px; }
  .rule.short { width:34mm; margin:14px auto; }
  .rule.left { margin:9mm 0 6mm; }
  .idx { text-align:center; color:var(--ink-soft); font-size:10pt; margin:0 0 4px; }
  h2 { text-align:center; font-size:18pt; margin:0; font-weight:600; letter-spacing:.02em; }
  figure { margin: 14px 0 10px; text-align:center; break-inside: avoid; }
  figure img { max-width:100%; max-height: ${figMaxH}mm; object-fit:contain; }
  /* 0.5.5：图注左对齐、离图约 5mm（原来居中且贴图，像说明书不像画册） */
  .cap { text-align:left; font-size:8.5pt; color:var(--ink-soft); margin:1.8mm 0 5mm; line-height:1.45;
    font-variant-numeric: tabular-nums; }
  .story { font-size:11pt; line-height:1.85; text-align:justify; text-indent:2em; margin:0 0 12px; }
  .techs { margin: 4px 0 10px; }
  .tech { display:flex; gap:8px; font-size:10.5pt; line-height:1.6; margin-bottom:4px; break-inside: avoid; }
  .tech span { flex:0 0 3em; color:#6b6b6b; font-weight:600; }
  .tech p { margin:0; color:var(--ink); }
  .tags { text-align:center; font-size:10pt; color:#6b6b6b; margin:10px 0 0; }
  .exif { text-align:center; font-size:9pt; color:#6b6b6b; margin:8px 0 0;
    font-variant-numeric: tabular-nums; }
  .category { text-align:center; font-size:10pt; color:#6b6b6b; margin:10px 0 0; }
  .mood { text-align:center; font-size:10pt; color:#6b6b6b; margin:4px 0 0; }
  .alt { text-align:center; font-size:8.5pt; color:var(--ink-soft); margin:4px 0 0; }

  .chapter-break { display:flex; flex-direction:column; align-items:center; justify-content:center;
    min-height: ${coverMinH}mm; text-align:center; break-before: page; }
  /* flow-root：章头最后那条 .rule 的 14px 下外边距不许塌出容器，
     否则 DOM 里量到的高度比 inlineHeadingHeightCm 算出来的少 7mm 左右，
     网格页就会多留一块白、或者反过来被顶到下一页。 */
  .chapter-inline { break-before: page; padding-top: 2mm; margin-bottom: 6mm; display: flow-root; }
  .chapter-no { margin:0; font-size:10pt; letter-spacing:.32em; color:var(--ink-soft); }
  .chapter-name { margin:10px 0 0; font-size:26pt; font-weight:600; letter-spacing:.04em; }
  .chapter-inline .chapter-name { font-size:17pt; }
  .chapter-note { margin:10px 0 0; font-size:11pt; color:#6b6b6b; }

  /* 0.6.4：总览页改成「左对齐一行标头 + 左对齐图注」，跟正文页同一条左边线 */
  .ov-head { display:flex; align-items:baseline; gap:4mm; margin:0 0 6mm;
    padding-bottom:3mm; border-bottom:0.3pt solid var(--line); }
  .ov-kicker { font-size:7.5pt; letter-spacing:.32em; color:var(--ink-soft); font-variant-numeric:tabular-nums; }
  .ov-title { margin: 0; font-size:16pt; text-align:left; letter-spacing:.02em; }
  .ov-count { margin-left:auto; font-size:8pt; color:var(--ink-soft); }
  /* 0.8.5：少张照片时整墙不再悬在页面中间（之前 margin:auto 0 上下居中，
     4 张时标题下方空一大块、下面更空），改成贴着标头往下排。 */
  .ov-grid { display:grid; gap: 5mm 4mm; margin:3mm 0 auto; align-items:start; }
  .ov-grid.cols-2 { grid-template-columns: repeat(2, 1fr); }
  .ov-grid.cols-3 { grid-template-columns: repeat(3, 1fr); }
  .ov-grid.cols-4 { grid-template-columns: repeat(4, 1fr); }
  .ov-cell { margin:0; break-inside: avoid; }
  .ov-cell img, .ov-ph { width:100%; aspect-ratio: 3 / 2; object-fit: cover; background:var(--paper-soft); display:block; }
  .ov-cell figcaption { margin-top:1.8mm; font-size:8.5pt; color:var(--ink-soft); text-align:left;
    overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
  .ov-cell figcaption b { font-weight:400; color:var(--ink); margin-right:2mm; }

  .chips { display:flex; flex-wrap:wrap; gap:6px; justify-content:center; margin:0 0 12px; }
  /* 0.8.5：胶囊、评分卡、建议卡全部去掉描边和底色 —— 整页只保留一种线
     （标签下面那道发丝线），层级靠字号与灰阶拉开。以前每块都有边框，
     米白纸上边框几乎看不见、深色纸上又抢戏，读者只看到一堆框。 */
  .chip { border:0; background:none; border-radius:0; padding:0; font-size:9pt; color:var(--ink); }
  .chip b { color:var(--ink-soft); font-weight:400; margin-right:2.4mm; }
  .module { border:0; background:none; border-radius:0; padding:0; margin:0 0 10px; break-inside: avoid; }
  .score { display:flex; align-items:center; gap:14px; }
  .score-num { font-size:24pt; font-weight:600; line-height:1; white-space:nowrap; }
  .score-num small { font-size:8pt; color:var(--ink-soft); font-weight:400; margin-left:3px; }
  .score-grid { flex:1; display:grid; grid-template-columns:1fr 1fr; gap:3px 16px; }
  .bar { display:grid; grid-template-columns:2.6em 1fr 2.2em; align-items:center;
    gap:6px; font-size:8.5pt; color:#6b6b6b; }
  .bar i { display:block; height:1px; background:var(--hairline); border-radius:0; overflow:hidden; }
  .bar em { display:block; height:100%; background:var(--ink-soft); }
  .bar u { text-decoration:none; text-align:right; color:var(--ink); font-variant-numeric: tabular-nums; }
  .advice { display:grid; grid-template-columns:repeat(3, 1fr); gap:8px; margin:0 0 10px; }
  .advice .card { border:0; border-left:0.18mm solid var(--hairline); background:none; border-radius:0;
    padding:0 0 0 2.4mm; break-inside: avoid; }
  .card-title { margin:0 0 4px; font-size:8.5pt; letter-spacing:.08em; color:var(--ink-soft); }
  .card-line { margin:0 0 2px; font-size:9pt; line-height:1.5; color:var(--ink); }

  /* 0.8.4 积木排版（第二轮重做）：几何**照抄排版台的画布** —— 12 列 × 24 行，
     每个块由 col/row/colSpan/rowSpan 乘出绝对矩形，left/top/width/height 全部内联写死。
     上一轮改成「行带」重排过一遍，看着整齐了，但排版台里对好的位置全部失效，
     所以这里回到绝对定位：排版台长什么样，印出来就是什么样。 */
  .gpage-sheet { overflow: hidden; }
  .gpage { overflow:hidden; break-inside: avoid; position:relative; }
  .gpage:last-child { break-after: auto; }
  .gitem { position:absolute; min-height:0; overflow:hidden; }
  .gitem-text { display:flex; flex-direction:column; padding:0; }
  /* 0.8.5：文字块 = 小标签 + 一道发丝线 + 内容。
     线只画在标签下面，内容多高、线就跟着多高；画布里剩下的空间是干净的纸。
     0.8.4 是给整格描边、内容顶在格里 —— 正文格常有六七厘米高、正文只有两行，
     导出后就是一大片**空框**，看着像排版崩了（用户：「有一些方框它都直接不显示」）。 */
  .glabel { margin:0; padding:0 0 0.9mm; flex:0 0 auto;
    font-size:6.4pt; line-height:1.25; letter-spacing:.2em;
    color:var(--ink-soft); border-bottom:0.18mm solid var(--hairline); }
  .gbody { margin-top:1.2mm; flex:0 1 auto; min-height:0; overflow:hidden; }
  /* 一格只有一行高时，标签与内容同排（标签占宽度、不占高度） */
  .gbody-inline { margin-top:0; display:flex; align-items:baseline; gap:1.6mm; }
  .glabel-inline { flex:0 0 auto; white-space:nowrap; font-size:6.4pt; letter-spacing:.14em; color:var(--ink-soft); }
  .gbody-inline > * { min-width:0; flex:0 1 auto; }
  .gitem-fig { display:flex; align-items:center; justify-content:center; }
  .gitem figure { margin:0; width:100%; height:100%; display:flex; align-items:center; justify-content:center; }
  .gitem figure img { max-width:100%; max-height:100%; object-fit:contain;
    border:0.2mm solid var(--hairline); }
  /* 0.8.3：圆角在积木路径也生效（以前只有竖排版照片页有），封面/总览不跟它走 */
  .gpage figure img, .gpage .gph { border-radius: var(--photo-radius, 0); }
  .gph { width:100%; height:100%; background: var(--line); }
  /* 积木里的字号以格子规划出的 fontPt 为基准（内联在 .gitem 上），子元素一律按 em 缩放。
     下面每个块的行高都必须和 pdf-grid.ts 里的测量口径一一对应（1.25/1.45/1.65…），
     否则「量出来 5 行、画出来 6 行」，最后一行又会被 overflow:hidden 切掉。 */
  .gitem .idx { margin:0; text-align:left; font-size:1em; line-height:1.3; font-variant-numeric:tabular-nums; }
  .gitem h2 { margin:0; text-align:left; font-size:1.45em; line-height:1.25; letter-spacing:.02em;
    overflow-wrap:anywhere; }
  .gitem .rule { display:none; }
  /* 图注：小一号 + 灰字 + 行首破折线，和正文分层次（不要和正文糊在一起） */
  .gitem .cap { margin:0; text-align:left; font-size:1em; line-height:1.45; color:var(--ink-soft);
    overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
  .gitem .story { margin:0; font-size:1em; line-height:1.65; text-indent:2em; text-align:justify;
    text-justify:inter-ideograph; word-break:normal; overflow-wrap:anywhere;
    font-variant-numeric:tabular-nums; }
  /* 拍摄手法：整行由代码按真实行高排好，这里不再用 max-height 兜底（那就是「切字」元凶） */
  .gitem .techs { margin:0; }
  .gitem .tech { font-size:1em; line-height:1.5; margin-bottom:0.5mm; gap:1.5mm; }
  .gitem .tech span { flex:0 0 2.6em; }
  .gitem .exif, .gitem .category, .gitem .mood, .gitem .alt, .gitem .tags {
    margin:0; text-align:left; font-size:1em; line-height:1.5;
    overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
  .gitem .tags { line-height:1.6; }
  .gitem .chips { margin:0; justify-content:flex-start; align-content:flex-start; gap:0.9mm 3.2mm; }
  /* 胶囊宽度参与折行计算，所以一律不换行（宽度按单行实测） */
  .gitem .chip { font-size:1em; padding:0; line-height:1.35; white-space:nowrap; }
  .gitem .chip b { margin-right:1.6mm; }
  .gitem .module { margin:0; padding:0; }
  .gitem .score { gap:2.5mm; }
  .gitem .score.compact { display:block; }
  .gitem .score-num { font-size:2.2em; }
  .gitem .score-num small { font-size:0.45em; }
  .gitem .score-grid { gap:0.4mm 3mm; }
  .gitem .bar { font-size:0.85em; line-height:1.3; }
  .gscore-line { margin:0.4mm 0 0; font-size:0.9em; line-height:1.45; color:#6b6b6b;
    font-variant-numeric:tabular-nums; }
  .gitem .advice { margin:0; gap:2.6mm; align-content:start;
    grid-template-columns:repeat(auto-fit, minmax(4.2cm, 1fr)); }
  .gitem .advice .card { padding:0 0 0 1.8mm; }
  .gitem .card-title { font-size:0.85em; margin:0 0 0.5mm; line-height:1.35; }
  .gitem .card-line { font-size:1em; line-height:1.5; margin:0; overflow-wrap:anywhere; }

  /* 0.6.3 排版统一：标题一律无衬线，正文用用户选的字体；
     次要信息统一 --ink-soft，分隔线统一 --line。 */
  h1, h2, h3, .chapter-name, .ov-title, .cover h1, .score-num, .ghead .gtitle {
    font-family: ${headFont.css}; font-weight: 600; letter-spacing: .01em;
  }
  .sub, .meta, .idx, .cap, .exif, .alt, .chapter-no, .chapter-note, .tags, .category, .mood,
  .gscore-line, .tech span, .ov-cell figcaption, .gcap { color: var(--ink-soft); }
  .rule, .ov-title + .rule { background: var(--line); }
  .ov-ph { background: var(--line); }
  .story, .gitem .story { font-family: ${bodyFont.css}; }
  .idx, .cap, .exif, .score-num, .chapter-no, .gcap, .gscore-num { font-variant-numeric: tabular-nums; }

  /* 卷首语 / 后记：只有字的一页。
     0.9.0：正文改成书刊行宽（126mm≈每行 32 字，满版 156mm 一行五十多字读不下去），
     首字下沉两行半，段间留 4mm —— 一页字要像一页字，而不是一段说明文。 */
  .prose { break-before: page; }  .prose .p-label { margin: 0; font-size: 9.5pt; letter-spacing: .28em; color: var(--ink-soft); }
  .prose h2 { margin: 8mm 0 4mm; font-size: 20pt; text-align: left; line-height: 1.25; }
  .prose .p-rule { width: 26mm; height: 0.5pt; background: var(--hairline); margin: 0 0 7mm; }
  .prose .p-body { max-width: 126mm; }
  .prose p { margin: 0 0 4mm; text-indent: 2em; text-align: justify; font-size: 11pt; line-height: 1.85; }
  .prose p:first-child { text-indent: 0; }
  .prose p:first-child::first-letter { float: left; font-size: 2.9em; line-height: .92; font-weight: 600;
    margin: .1em .14em 0 0; color: var(--ink); }
  ${designCss(env)}
</style></head><body>
${settings.includeCover ? cover : ''}
${overview}
${bodyParts.join('\n')}
${padPages}
</body></html>`);
}

/**
 * 0.9.0：把页脚里的「总页数」占位符换成真实页数。
 * 一本书的页数要等所有页都拼完才知道，所以页脚先生成占位符，这里统一回填。
 * 数的是**纸的张数**（封面算一张，只是不印页脚），末尾补的空白页不算 ——
 * 于是最后一页一定印成「N / N」，不会出现「22 / 21」这种自相矛盾的数字。
 */
function withFolioTotal(html: string): string {
  let sheets = 0;
  for (const m of html.matchAll(/<section class="([^"]*)"/g)) {
    const cls = m[1] ?? '';
    if (/\bblank\b/.test(cls)) continue;
    sheets += 1;
  }
  return html.split(FOLIO_TOTAL_TOKEN).join(String(Math.max(1, sheets)));
}

export interface PdfResult {
  ok: boolean;
  filePath?: string;
  canceled?: boolean;
  fallback?: boolean;
  error?: string;
  /** 指定目录写失败、已回退成下载时的原因（0.9.0；pdf 主进程直接报错，一般用不到） */
  failedReason?: string;
  /** 0.8.9：导出体检单 */
  report?: ExportAuditReport;
}

export async function exportToPdf(params: ExportPdfParams): Promise<PdfResult> {
  const html = await buildAlbumHtml(params);
  // 0.9.2：排版完成 → 交给主进程渲染存盘
  params.onStage?.('packing', '正在合成 PDF…', '主进程渲染成纸上尺寸，再量一遍版面');
  // 0.9.0：文件名走统一模板（「2024/川西」这类项目名里的斜杠会被清洗，否则保存框直接失败）
  const defaultName = renderFileName({
    template: params.settings.fileNameTemplate,
    projectName: params.project.name,
    format: 'pdf',
    photoCount: params.photos.length,
  });
  const api = typeof window !== 'undefined' ? window.photoStory : undefined;
  const layout = resolveLayout(params.settings);

  if (api?.exportPdf) {
    const result = await api.exportPdf({
      html,
      defaultName,
      dir: (params.outputDir ?? '').trim() || undefined,
      pageSize: layout.paper === 'a5' ? 'A5' : 'A4',
      landscape: layout.landscape,
      // 主进程按英寸接收；装订线加到左边距
      marginMm: layout.marginMm,
      gutterMm: layout.gutterMm,
    });

    // 0.8.9：主进程在同一张页面上量了尺寸 —— 整理成体检单
    const report =
      result.ok && result.audit
        ? buildPdfReport({
            fileName: defaultName,
            photoCount: params.photos.length,
            measured: result.audit,
          })
        : undefined;

    return {
      ok: result.ok,
      filePath: result.filePath,
      canceled: result.canceled,
      error: result.error,
      report,
    };
  }

  // 浏览器环境：打开打印窗口，让系统另存为 PDF
  const win = window.open('', '_blank', 'width=900,height=1000');
  if (!win) return { ok: false, error: '浏览器拦截了弹出窗口' };
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  window.setTimeout(() => win.print(), 600);
  return { ok: true, fallback: true };
}