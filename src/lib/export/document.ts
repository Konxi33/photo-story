// src/lib/export/document.ts
'use client';

import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  PageBreak,
  PageNumber,
  Paragraph,
  TextRun,
  type ISectionOptions,
  type Table,
} from 'docx';

import {
  CM_TO_TWIPS,
  WORD_COLORS,
  WORD_FOOTER,
  WORD_FONTS,
  WORD_HEADER,
  WORD_PAGE,
  WORD_PAPER,
  toDocxColor,
} from '@/config/wordLayout';
import type { ExportSettings, Photo, Project } from '@/types/domain';

import { padForBook } from '@/lib/book/signature';

import { buildAppendix } from './appendix';
import { blockHasContent } from './bands';
import { normalizeExportSettings, paperTintOption } from './bookStyle';
import { buildProsePage } from './prose';
// 0.6.1：流式排版（buildPhotoSection）已不再用于导出 —— 它保证不了「一张图和它的文字不跨页」。
// 所有单页现在都走 buildGridPhotoSection（12×24 网格表），需要老观感时由 resolveLayout 折成竖排网格。
import { buildCanvasBandsSection, buildLandscapePairSection, canPairLandscape, buildSingleFlowSection } from './word-grid';
import { buildChapterHeading, buildChapterOpener, planChapters, type ChapterPlan } from './chapter';
import { buildCoverSection } from './cover';
import { buildRunFont, buildRunStyle, configureExportFonts } from './fonts';
import type { EncodedImage } from './image-encode';
import { exportContentCm, exportContentHeightCm } from './metrics';
import { buildOverviewSection, overviewCropMode, planOverviewGrid } from './overview';
import { collapsePageBreaks } from './paragraphs';

export interface BuildDocumentParams {
  project: Project;
  photos: Photo[];
  images: Map<string, EncodedImage>;
  thumbs: Map<string, EncodedImage>;
  coverImage?: EncodedImage;
  settings: ExportSettings;
  exportDate: Date;
  /** 0.5.2：编排台排好的章节；为空时按原来的平铺顺序导出 */
  chapters?: { id: string; title: string; note: string; photoIds: string[] }[];
}

export function buildDocument(params: BuildDocumentParams): Document {
  const { project, photos, images, thumbs, coverImage, exportDate, chapters } = params;
  // 0.6.3：相框已经把机型/参数烧进图片时，不再重复印相机信息与参数表
  const settings = normalizeExportSettings(params.settings);
  // 0.8.8：整本书的字体一次定下来 —— 封面/章节/总览/附录/页眉页脚也跟用户选的字体走
  configureExportFonts(settings);

  // 0.5.4：封面单独成节 —— 这样封面不参与页码，正文第一页才从「第 1 页」开始，
  // 打印装订出来更正式；封面节也不印页眉。
  const coverChildren: (Paragraph | Table)[] = [];
  if (settings.includeCover) {
    coverChildren.push(
      ...buildCoverSection({
        projectName: project.name,
        coverImage,
        photoCount: photos.length,
        exportDate,
        // 节分隔本身就会另起一页，封面里不能再补一个分页，否则多出一页空白
        endWithBreak: false,
        contentWidthCm: exportContentCm(settings),
        // 0.8.3：封面日期可选（送人的册子不想让导出日期占住封面）
        showDate: settings.showDate !== false,
      }),
    );
  }

  const children: (Paragraph | Table)[] = [];
  let hasPreviousContent = false;

  const chapterPlan: ChapterPlan[] =
    chapters && chapters.length > 0 ? planChapters(photos, chapters).plan : [];

  if (settings.includeOverview && photos.length > 0) {
    // 0.5.4：按可用高度反推网格，能让全部照片挤进一页就挤进去（打印别浪费纸），
    // 用户选的列数只作为下限/起点。
    const grid = planOverviewGrid({
      count: photos.length,
      contentWidthCm: exportContentCm(settings),
      contentHeightCm: exportContentHeightCm(settings),
      minColumns: settings.overviewColumns,
      maxColumns: 6,
    });

    children.push(
      ...buildOverviewSection({
        photos,
        images: thumbs,
        columns: grid.columns,
        exportDate,
        rowsPerPage: grid.rowsPerPage,
        rowGapPt: grid.rowGapPt,
        // 0.9.4.1：缩略图按列宽放大，少图项目不再留下半页空白
        thumbWidthCm: grid.thumbWidthCm,
        // 0.8.10：余量一半加行距、一半做顶部留白，图墙落在版心中段
        topPadCm: grid.topPadCm,
        // 1.0.0.1：缩略图默认 cover（按格子 3:2 中心裁），可被设置改成 contain 不裁
        crop: overviewCropMode(settings),
        contentWidthCm: exportContentCm(settings),
        // 0.8.4：日期跟「封面印日期」同一个开关走。
        showDate: settings.showDate !== false,
        // 0.8.3：总览页一律不在末尾补分页符。
        // 原来是「没有章节时才补」，结果总览 → 第一张照片时，
        // 总览尾部的分页符 + 照片页自己的 pageBreakBefore 叠成两次分页，
        // Word 里就多出一整页白纸（用户反馈的「直接不同一页」，其实中间夹了白页）。
        endWithBreak: false,
      }),
    );
    hasPreviousContent = true;
  }

  const plannedIds = new Set(chapterPlan.flatMap((entry) => entry.photos.map((p) => p.id)));
  // 0.6.3：卷首语。画册正文前面那一段「为什么拍这些」，比任何排版技巧都更能把人留住。
  if (settings.preface && settings.preface.trim().length > 0) {
    children.push(
      ...buildProsePage({
        label: '写在前面',
        title: settings.prefaceTitle?.trim() || '写在前面',
        body: settings.preface,
        contentWidthCm: exportContentCm(settings),
        contentHeightCm: exportContentHeightCm(settings),
      }),
    );
    hasPreviousContent = true;
  }

  const restPhotos = chapterPlan.length > 0 ? photos.filter((p) => !plannedIds.has(p.id)) : photos;

  let photoIndex = 0;
  // 导出顺序里的照片（章节顺序 + 未编排尾巴），技术附录按这个顺序编号
  const ordered: Photo[] = [];

  /**
   * 0.6.1：**一律走网格渲染**。
   * 起因是用户实测两件事：①默认模板（竖排流式）会出现「图在这页、说明跑到下一页」；
   * ②自己摆的版式里文字超出格子、多的字塞不下。
   * 网格页是「一张 12×24 的表格 + 不跨行」，天然不会把一张照片和它的文字拆到两页；
   * 放不下时 `planLayoutPage` 会先缩字号、再让照片腾行，最后才截断。
   * 没有 `settings.grid` 的老项目用 `resolveLayout()` 折成竖排网格，观感与旧版接近。
   */
  const contentCm = exportContentCm(settings);
  const fullHeightCm = exportContentHeightCm(settings);

  // 「左 8 / 右 4」两栏：块全都落在左半或右半，没有跨栏的复杂摆位
  // 0.6.6：用户在排版台上挪过位置时走「画布流式」（把格子位置印出来，但不裁字）；
  // 没挪过（默认预设 / useGrid=false）仍走单栏流式，保证默认流程零回归。
  // 0.8.6：只要用户在排版台上开着画布（useCanvas + items），Word 就照画布排。
  // 之前用 hasCustomPlacement 判定「有没有挪过位置」，结果「画布的默认双栏」被当成没改过，
  // 导出的 Word 仍是单栏流式 —— 用户原话「排版台对 Word 好像并没有什么用」。
  // 现在：开画布 = 按画布；没开画布 = 单栏流式（默认流程零回归）。
  const canvasFlow = settings.useCanvas === true && (settings.grid?.items?.length ?? 0) > 0;
  const photoPage = (
    photo: Photo,
    index: number,
    opts: { isFirst: boolean; hasChapterHeading?: boolean; heading?: (Paragraph | Table)[] },
  ): (Paragraph | Table)[] => {
    const image = images.get(photo.id);
    if (!image) return [];
    // 0.6.6：排版台有自定义位置 → 按「行带 + 比例列宽」画，图片在左文字在右就真的是左右。
    if (canvasFlow) {
      return buildCanvasBandsSection({
        photo,
        index,
        image,
        settings,
        contentCm,
        // 0.8.4：行带规划要拿版心高当上限，否则横构图的照片会把一页撑破、
        // 配文被挤到下一页（用户投诉的「图和字不在同一页」）
        contentHeightCm: fullHeightCm,
        heading: opts.heading,
        pageBreakBefore: !opts.isFirst,
      });
    }
    // 0.6.3：默认版式走「单栏流式」——纯段落、零嵌套表、零固定行高。
    // Word/LibreOffice 的 HeightRule.EXACT 不裁内容，一旦块比格子高就字压字；
    // 单栏流式让段落自然往下排，排满一页自动翻页，永远不会重叠或被裁。
    // 用户在排版台定的「顺序」仍被尊重（buildSingleFlowSection 内部用 layoutOrder）。
    return buildSingleFlowSection({
      photo,
      index,
      image,
      // 0.8.5：Word 走单栏流式，但**板块集合要跟排版台的画布一致**。
      // 之前用的是 settings.blocks（一份可能过期的顺序表），而画布上的 items 才是
      // 用户真正摆的东西 —— 两边不一致时，PDF 有正文而 Word 没有（用户：「根本不是一个样子」）。
      settings:
        settings.useCanvas && settings.grid?.items?.length
          ? { ...settings, blocks: settings.grid.items.map((item) => item.id) }
          : settings,
      contentCm,
      contentHeightCm: fullHeightCm,
      heading: opts.heading,
      pageBreakBefore: !opts.isFirst,
    });
  };

  // 1.0.0.1：横构图两图同页。
  //
  // 起因是用户直接指出的观感问题：3:2 横图在 A4 版心里高度被版心宽锁死在
  // 16.6 / 1.5 = 11.07cm，一图一页时页底怎么调都剩一大块白（实测 46.1%）。
  // 页首呼吸只能把白挪个位置，治不好 —— 真正的问题是「横图不该独占一页」。
  // 所以这里在**单栏流式**（用户没开画布）里把连续两张横图排进同一页；
  // 开画布的项目不动，用户自己摆的版式优先。
  // 配不上的（竖图、方图、单张、章末落单）仍各自独占一页，行为与 1.0.0 一致。
  const pairLandscape =
    (settings as { pairLandscape?: unknown } | null | undefined)?.pairLandscape !== false;

  // 1.0.0.1：这张照片除了「标题 / 图注 / 正文」之外还有别的块吗？
  // 两图同页只印这三样；一旦有拍摄手法、评分、建议、标签、氛围、无障碍、参数、EXIF，
  // 并页就等于把它们丢掉 —— 宁可让这两张各自独占一页，也不静默少印内容。
  const EXTRA_BLOCK_IDS = ['params', 'exif', 'technique', 'score', 'advice', 'tags', 'mood', 'alt', 'category'] as const;
  const hasExtraBlocks = (photo: Photo): boolean =>
    EXTRA_BLOCK_IDS.some((id) => {
      if (!blockHasContent(id, photo, settings)) return false;
      // 版式里根本没排这个块时不算「会丢的内容」（用户在排版台关掉了它）
      if (Array.isArray(settings.blocks) && settings.blocks.length > 0) {
        return settings.blocks.includes(id);
      }
      return true;
    });

  const appendPhotoPages = (
    list: Photo[],
    optsOf: (i: number) => {
      isFirst: boolean;
      hasChapterHeading?: boolean;
      heading?: (Paragraph | Table)[];
    },
  ): void => {
    for (let i = 0; i < list.length; i += 1) {
      const photo = list[i];
      const opts = optsOf(i);
      const nextPhoto = list[i + 1];
      const image = images.get(photo.id);
      const nextImage = nextPhoto ? images.get(nextPhoto.id) : undefined;
      if (pairLandscape && !canvasFlow && nextPhoto && image && nextImage && canPairLandscape({ image }, { image: nextImage }, {
        a: hasExtraBlocks(photo),
        b: hasExtraBlocks(nextPhoto),
      })) {
        const firstIndex = photoIndex + 1;
        const secondIndex = photoIndex + 2;
        photoIndex += 2;
        ordered.push(photo, nextPhoto);
        children.push(
          ...buildLandscapePairSection({
            photos: [photo, nextPhoto],
            indexes: [firstIndex, secondIndex],
            images: [image, nextImage],
            settings,
            contentCm,
            contentHeightCm: fullHeightCm,
            heading: opts.heading,
            pageBreakBefore: !opts.isFirst,
          }),
        );
        i += 1;
        continue;
      }
      photoIndex += 1;
      ordered.push(photo);
      children.push(...photoPage(photo, photoIndex, opts));
    }
  };

  chapterPlan.forEach((entry, chapterIdx) => {
    // 章扉要占一整页，只留给「照片够多、值得单独开一个单元」的章节（≥4 张）。
    // 一张或两三张的小章节用紧凑章头压在同一页顶端，否则一本 20 张的书会被扉页切成碎片
    // —— 摄影书里这也是常见做法：小章做「节」，大章才做「章」。
    // 0.8.5：章节标题就是日期时（用户常按拍摄日给章节命名，如「7月15日」），
    // 一页顶上一行「第 01 章 7月15日」在整本书里重复十几次，读起来就是一道
    // 日期分割线；扉页更糟 —— 整页只有一个日期。这类章节一律不印章头。
    const dateTitle = /^\d{1,2}\s*月\s*\d{1,2}\s*日$/.test((entry.chapter.title ?? '').trim());
    const compact = entry.photos.length <= 3 || dateTitle;

    if (compact) {
      // 0.6.1：章头不再单独 push 进 children，而是随第一张照片一起交给
      // word-grid —— 只有它知道这页顶上占了多少高度，才能把 12×24 表格
      // 压到「章头 + 照片页 ≤ 一页」以内。否则每章都会多出一张白页。
      const heading = dateTitle
        ? []
        : buildChapterHeading({
            index: chapterIdx + 1,
            title: entry.chapter.title,
            note: entry.chapter.note,
            contentWidthCm: exportContentCm(settings),
            compact: true,
          });
      hasPreviousContent = true;

      appendPhotoPages(entry.photos, (i) => ({
        // 章头已经把这页开好了，第一张照片别再分一次页
        isFirst: i === 0,
        hasChapterHeading: i === 0 && heading.length > 0,
        heading: i === 0 && heading.length > 0 ? heading : undefined,
      }));
      return;
    }

    const hasPhotosAfter = entry.photos.length > 0 || restPhotos.length > 0;
    children.push(
      ...buildChapterOpener({
        index: chapterIdx + 1,
        title: entry.chapter.title,
        note: entry.chapter.note,
        hasPreviousContent,
        // 空章且后面还有内容时不再额外分页，避免多出一页白纸
        endWithBreak: hasPhotosAfter,
        contentWidthCm: exportContentCm(settings),
        contentHeightCm: exportContentHeightCm(settings),
      }),
    );
    hasPreviousContent = true;

    appendPhotoPages(entry.photos, () => ({ isFirst: false }));
  });

  // 没有编进任何章节的照片，按原顺序接在最后，不悄悄丢片
  // 注意：这里要用「待处理的序号」判断是不是全书第一张 —— 以前是在循环里先自增再判
  // `photoIndex === 1`，换成按索引回调后必须写成 `photoIndex + i + 1`，
  // 否则第一张照片会多分一次页（story600 / longcap / a5-gutter 实测多出一页）。
  appendPhotoPages(restPhotos, (i) => ({
    isFirst: photoIndex + i + 1 === 1 && !hasPreviousContent,
  }));

  // 0.6.3：后记，放在图版之后、技术附录之前
  if (settings.afterword && settings.afterword.trim().length > 0) {
    children.push(
      ...buildProsePage({
        label: '后记',
        title: '后记',
        body: settings.afterword,
        contentWidthCm: exportContentCm(settings),
        contentHeightCm: exportContentHeightCm(settings),
      }),
    );
  }

  // 0.5.5：图注不再挂一串参数，参数统一收到书末技术附录（真实摄影书的做法）。
  // captionStyle === 'both' 时参数已经在图注里，就不再重复印一遍。
  const withAppendix =
    settings.includeTechnique !== false && (settings.captionStyle ?? 'title') !== 'both' && ordered.length > 0;
  if (withAppendix) {
    children.push(
      ...buildAppendix({
        photos: ordered,
        contentWidthCm: exportContentCm(settings),
        contentHeightCm: exportContentHeightCm(settings),
      }),
    );
  }

  // 0.8.1：印张补页 —— 页数凑成 4 的倍数，装订出来最后一叠不空半张。
  // 页数是按预览那套规则估的（Word 的真实分页只有排完才知道），差一页也不影响阅读。
  if (settings.padSignature) {
    const pad = padForBook(chapters ?? [], {
      flatPhotoCount: ordered.length,
      hasCover: settings.includeCover === true,
      hasOverview: settings.includeOverview !== false,
      hasAppendix: withAppendix,
    });
    for (let i = 0; i < pad; i += 1) {
      children.push(new Paragraph({ children: [new PageBreak()] }));
    }
  }

  // 0.8.3：纸面底色在 Word 里也要真的铺上去。
  // docx 的 `background` 会让整张纸（含页边距）都变成这个颜色，
  // 米白/浅灰两档都适用；墨黑档不铺 —— Word 里正文仍是深色字，铺黑会印成一片糊。
  const tint = paperTintOption(settings.paper);
  const background =
    settings.paper && settings.paper !== 'white' && settings.paper !== 'night'
      ? { color: tint.bg.replace('#', '') }
      : undefined;

  return new Document({
    creator: '照片故事',
    title: project.name,
    description: photos.length + ' 张照片的照片故事',
    ...(background ? { background } : {}),
    styles: {
      default: {
        document: {
          run: {
            font: buildRunFont(WORD_FONTS.storyBody),
            size: WORD_FONTS.storyBody.sizeHalfPt,
            color: toDocxColor(WORD_COLORS.nearBlack),
          },
        },
      },
    },
    sections: [
      ...(coverChildren.length > 0
        ? [
            buildSection({
              project,
              settings,
              children: collapsePageBreaks(coverChildren),
              variant: 'cover',
            }),
          ]
        : []),
      buildSection({
        project,
        settings,
        // 0.5.4：章节扉页自带分页，紧接着的照片又按 pageBreakPerPhoto 分一次，
        // 会在打印稿里印出整张空白页 —— 连续的重复分页在这里统一去掉。
        children: collapsePageBreaks(children),
        variant: 'body',
      }),
    ],
  });
}

function buildSection(params: {
  project: Project;
  settings: ExportSettings;
  children: (Paragraph | Table)[];
  /** cover = 封面节：不印页眉页脚、不计页码；body = 正文节：页码从 1 开始 */
  variant: 'cover' | 'body';
}): ISectionOptions {
  const { project, settings, children, variant } = params;
  const isCover = variant === 'cover';

  const header = new Header({
    children: [
      new Paragraph({
        alignment: AlignmentType.RIGHT,
        border: {
          bottom: {
            style: BorderStyle.SINGLE,
            size: WORD_HEADER.borderSizeEighths,
            color: toDocxColor(WORD_HEADER.borderColor),
            space: 1,
          },
        },
        spacing: { before: 0, after: 80, line: 240, lineRule: 'auto' },
        children: [
          new TextRun({
            ...buildRunStyle(WORD_FONTS.header, {
              color: toDocxColor(WORD_HEADER.color),
            }),
            text: project.name,
          }),
        ],
      }),
    ],
  });

  const footer = new Footer({
    children: [
      new Paragraph({
        // 0.9.0：页脚统一到外侧（右），口径「N / 总页数」，与 PDF 的 .pg-folio 同一套。
        // 以前是居中「第 N 页」，既和 PDF 的位置不一致，也不知道全书到底几页。
        alignment: AlignmentType.RIGHT,
        spacing: { before: 0, after: 0, line: WORD_FOOTER.lineTwips, lineRule: 'auto' },
        children: [
          new TextRun({
            ...buildRunStyle(WORD_FONTS.footer, {
              color: toDocxColor(WORD_FOOTER.color),
            }),
            children: [PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES],
          }),
        ],
      }),
    ],
  });

  const blank = new Header({
    children: [new Paragraph({ children: [new TextRun({ text: '' })] })],
  });
  const blankFooter = new Footer({
    children: [new Paragraph({ children: [new TextRun({ text: '' })] })],
  });

  // 0.3.0：方向 / 页边距 / 分栏；0.5.4：纸张（A4/A5）与装订线
  const paper = WORD_PAPER[settings.paperSize ?? 'a4'] ?? WORD_PAPER.a4;
  const landscape = settings.orientation === 'landscape';
  const marginCm = settings.margins === 'narrow' ? 1.6 : settings.margins === 'wide' ? 3.0 : 2.2;
  const marginTwips = CM_TO_TWIPS(marginCm);
  const gutterCm = settings.gutter ?? 0;
  const gutterTwips = CM_TO_TWIPS(gutterCm);

  return {
    properties: {
      // 封面节不参与页码；正文节从 1 开始，且首页也照常印页眉
      titlePage: false,
      column: settings.bodyColumns === 2 ? { count: 2, space: 420 } : undefined,
      page: {
        size: {
          width: landscape ? paper.heightTwips : paper.widthTwips,
          height: landscape ? paper.widthTwips : paper.heightTwips,
        },
        margin: {
          top: marginTwips,
          right: marginTwips,
          bottom: marginTwips,
          // 装订线：左侧多留白，正文不变形（不镜像，只加宽左边）
          left: marginTwips + gutterTwips,
          // 0.8.8 修：装订线已经在 left 里加过一次了，这里不能再报 ——
          // Word 会把 w:gutter 再加到左边距上，等于扣两次，
          // 版心比表格窄 1cm，整张表往右顶出页面（右栏文字压在页边外、图偏右）。
          gutter: 0,
          header: WORD_PAGE.headerDistanceTwips,
          footer: WORD_PAGE.footerDistanceTwips,
        },
        // 0.9.0：正文节不再把页码重置成 1 —— 页脚口径是「第几张纸 / 一共几张纸」，
        // 封面算第 1 张（只是不印页脚），所以第一张正文页是 2。这样 TOTAL_PAGES
        // 和肉眼数出来的页数一致，不会出现「23 / 22」这种印错的数字。

      },
    },
    // 封面节：干净的一张封面，不要页眉页脚
    headers: isCover
      ? { default: blank }
      : settings.showHeader
        ? { default: header }
        : { default: blank },
    footers: isCover ? { default: blankFooter } : { default: footer },
    children,
  };
}
