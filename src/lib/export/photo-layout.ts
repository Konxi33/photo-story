// src/lib/export/photo-layout.ts
//
// 0.8.10：PDF 照片页的「自适应重排」。
//
// 0.8.5 的 canvas.ts 已经做到「横向照抄画布、纵向按列往下流」，但它只做压实、
// 不做分配：照片按画布格子的宽度缩放完就定了，竖构图照片（2:3、3:4）只占六十毫米
// 宽，两边各挂五十毫米白；压实之后页底又空着一大片。用户原话是「还是有种半成品的感觉」。
//
// 这个文件在 planCanvasPage() 之后、渲染之前跑（纯函数，不碰 DOM）：
//   1. 丢空块：blockHasContent 为 false、或渲染端注定只吐一个空标签的，不渲染也不占位
//      —— 很多照片没有评分/点评，画布右栏就只剩两块，「排到一半没内容了」；
//   2. 尊重画布的左右分栏意图：横跨整幅的块（标题 / 通栏照片 / 类别 …）独占一行；
//      其余块按画布里的 col 判断左右，**横向不重叠的就合成一行并排**（参数 | 标签、
//      拍摄手法 | 无障碍）—— 这正是画布想表达的「两栏」，也是省竖向空间的关键；
//   3. 每块高度用 text-measure 真实量（与渲染端同一把尺子 canvas.measureCell），
//      不再按画布行高；
//   4. 照片按真实画幅算尺寸：高度 = 真实内容和页高的差额（夹 62% 版心上限），
//      宽度 = 高度 × 画幅 —— 横图因此撑满整幅版心，竖图是一张靠左贴边的大竖图，
//      右边那一栏留给紧随其后的窄块，不再是居中悬空一小块；
//   5. 余量按「先照片（最多到版心 62%）→ 再块间距（每个最多 +0.6cm）→ 最后页底」吃掉；
//   6. 装不下时先收字号（10.5 → 9.5 → 9 → 8.5pt），再按 DROP_ORDER 让块；
//      让到底也装不下就标 fits:false，调用方退回画布几何。

import type { ExportSettings, Photo } from '@/types/domain';

import { blockHasContent } from './bands';
import type { PhotoBlockId } from './blocks';
import { CELL_GAP_CM, FONT_LADDER, measureCell } from './canvas';

/* -------------------------------- 常量 -------------------------------- */

/** 块与块之间的统一基准距离（cm） */
export const FLOW_GAP_CM = 0.45;
/** 紧邻照片（上面或下面）的那条缝（cm）：标题→图、图→正文贴得更紧，照片才像主角 */
export const FLOW_GAP_NEAR_IMAGE_CM = 0.3;
/** 照片最多占版心高度的这个比例（至少给文字留 38%） */
export const IMAGE_MAX_RATIO = 0.62;
/** 余量分给块间距时，每个缝最多再加这么多（cm） */
export const GAP_SLACK_MAX_CM = 0.6;
/** 并排两栏之间的间隙（cm）—— 与 canvas.ts 的 CELL_GAP_CM 同值，横向口径不能有两套 */
export const COL_GUTTER_CM = CELL_GAP_CM;
/**
 * 量高时给文字框额外让出的宽度（cm）。
 *
 * canvas.measureCell 内部按「宽 − 2.2mm」量字（那是给画布积木留的保守余量），
 * 但照片页渲染端只扣 0.4mm 内边距。照 2.2mm 量出来，每块都要多算一行，
 * 页面上就表现成「正文底下空一道、参数块被推下去」。这里补回 1.2mm，
 * 让量出的行数贴近真实排版，同时仍保留 1mm 余量，不至于把字裁掉。
 */
const MEASURE_WIDTH_SLACK_CM = 0.12;
/** 画幅比小于这个值算「竖构图」：照片靠左贴边，不要居中悬空 */
export const PORTRAIT_ASPECT = 0.95;
/** 照片的最小可视尺寸（cm） */
const MIN_IMAGE_CM = 3;
/** 缩到这个尺寸以下就不算「照片是主角」：字号降一级也要让照片比这个大 */
export const IMAGE_COMFORT_CM = 4.2;
/** 照片「好看」的下限：占版心高的这个比例（低于它就先降字号再降照片） */
export const IMAGE_TARGET_RATIO = 0.32;
/** 正文字号的下限（pt）：低于这个字号，照片再大也难看 */
export const READABLE_FONT_PT = 9.5;
/** 换一档版式能换来多少照片高度才值得（cm）：差别太小就保住字号与信息量 */
export const IMAGE_GAIN_CM = 2;
/** 没有照片时的安全宽度（cm） */
const MIN_UNIT_CM = 1.4;
/** 装不下时让块的顺序（与 canvas.ts 同一个价目表）：先附注，正文/照片/标题最后动 */
export const DROP_ORDER: PhotoBlockId[] = [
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

/** 「附注」级的块：为了照片大一点可以让掉它们。0.8.10 实测全是附注也够，故取全量 */
export const NOTE_DROP_LIMIT = DROP_ORDER.indexOf('tags') + 1;

/** 这几块横跨过半幅时当「行带」：一条压满一页宽，图下面紧接着就是正文 */
const FULL_WIDTH_BANDS = new Set<PhotoBlockId>(['title', 'category', 'caption', 'index', 'image']);

/* -------------------------------- 类型 -------------------------------- */

export interface PhotoFlowInput {
  photo: Photo;
  settings: ExportSettings;
  /** 画布里的块（col/colSpan 与 planCanvasPage 同一口径；row 决定先后） */
  items: { id: PhotoBlockId; col: number; row: number; colSpan: number; rowSpan?: number }[];
  cols: number;
  /** 版心宽（cm） */
  contentCm: number;
  /** 这一页真正能给内容用的高度（cm，已扣章头与安全余量） */
  pageHeightCm: number;
  /** 照片画幅比（宽 / 高） */
  aspect: number;
  /** 第几张（图注/序号测量要用），从 1 起 */
  index?: number;
}

export interface PhotoFlowCell {
  id: PhotoBlockId;
  leftCm: number;
  topCm: number;
  widthCm: number;
  heightCm: number;
  /** 文字块字号（图片为 0） */
  fontPt: number;
  /** 该字号下这块文字需要的高度（cm） */
  needCm: number;
  /** 只有一行：标签与内容同排 */
  inline: boolean;
}

export interface PhotoFlowPlan {
  cells: PhotoFlowCell[];
  /** 内容底边（cm） */
  bottomCm: number;
  /** 照片格的框（cm）—— 与照片画出来的尺寸一致 */
  imageHeightCm: number;
  imageWidthCm: number;
  /** 照片靠左贴边（竖构图，或画布里本来就靠左） */
  imageAlignedLeft: boolean;
  /** 为了塞进一页而省掉的块 */
  dropped: PhotoBlockId[];
  /** 没内容（或渲染不出东西）的块：不渲染、不占位 */
  empty: PhotoBlockId[];
  /** 最终统一的块间距（cm，不含照片旁那条 0.3） */
  gapCm: number;
  /** 页底还剩下的高度（cm），调用方留着，不硬撑 */
  bottomGapCm: number;
  fontPt: number;
  /** 是否排进了一页（false = 让块让到底也装不下，调用方应退回画布几何） */
  fits: boolean;
}

/** 一块在行里的测量结果 */
interface Unit {
  id: PhotoBlockId;
  leftCm: number;
  widthCm: number;
  heightCm: number;
  fontPt: number;
  needCm: number;
  inline: boolean;
  /** 这块上方额外加的缝（cm）：竖图右侧那一栏要顺着照片高度摊开，不能挤在顶上 */
  gapExtraCm?: number;
}

/** 一行：并排的几块（横向互不重叠），行高取最高的一块 */
interface RowPlan {
  units: Unit[];
  hasImage: boolean;
  heightCm: number;
}

/** 一次尝试的参数 */
interface Pass {
  fontPt: number;
  /** 还没排的块的白名单（装不下时裁尾巴） */
  ids: PhotoBlockId[];
  limitCm: number;
  /** 照片框高度（cm）—— 由 planPhotoFlow 算好，带 62% 上限 */
  figureHCm: number;
  /**
   * 要不要把余量分给块间距。量高度、判「装不装得下」时必须关掉：
   * 开着的话每次量的高度都被余量撑满，等于自己喂自己，永远算不出真实余量。
   */
  distribute: boolean;
}

/** 一次尝试的结果 */
interface Layout {
  cells: PhotoFlowCell[];
  bottomCm: number;
  figureCm: number;
}

/* ------------------------------- 小工具 ------------------------------- */

/** 这一条块在画布里跨几列（越界也会被夹回画布内） */
function spanOf(item: { col: number; colSpan: number }, cols: number): number {
  const start = Math.max(0, Math.min(Math.round(item.col), cols - 1));
  return Math.max(1, Math.min(Math.round(item.colSpan), cols - start));
}

function startOf(item: { col: number }, cols: number): number {
  return Math.max(0, Math.min(Math.round(item.col), cols - 1));
}

function isLeftSide(item: { col: number; colSpan: number }, cols: number): boolean {
  return item.col + spanOf(item, cols) / 2 <= cols / 2;
}

/** 这一块在版面里的横坐标：照抄画布列位置，再夹回版心内 */
function leftOf(item: { col: number; colSpan: number }, cols: number, colCm: number, contentCm: number): number {
  const w = boxWidthOf(item, cols, colCm);
  return Math.max(0, Math.min(Math.round((startOf(item, cols) * colCm + COL_GUTTER_CM / 2) * 100) / 100, contentCm - w));
}

/**
 * 这一块在版面里的宽度：画布列宽扣掉栏间距。
 *
 * 画布里的列是「占位」不是「像素」：两块并排的格子本来就该有一条缝。原来宽度直接取
 * span*colCm 又不减缝，正文就会顶着评分的大数字排（realActual 审计里肉眼可见）。
 */
function boxWidthOf(item: { col: number; colSpan: number }, cols: number, colCm: number): number {
  return Math.max(1, spanOf(item, cols) * colCm - COL_GUTTER_CM);
}

/**
 * 这一条块是不是「行带」。
 *
 * 用户摆画布时会为了避开别的块把标题横向缩一点（比如 11 列宽的标题被 1 列宽的序号
 * 挤到第二列起），看着窄、其实是横跨整幅的大块。所以「横跨过半幅」也算行带 ——
 * 但只认本来就是横排的块（照片 / 标题 / 图注 / 类别 / 序号）；正文这种宽格子
 * 依然按左右栏走，那是用户真正想要的「图文并排」。
 */
function isBandItem(item: { id: PhotoBlockId; col: number; colSpan: number }, cols: number): boolean {
  if (!FULL_WIDTH_BANDS.has(item.id)) return false;
  const span = spanOf(item, cols);
  return span >= cols || (span > cols / 2 && isLeftSide(item, cols));
}

function hasText(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * 这一块是不是注定渲染不出东西。
 *
 * `blockHasContent` 只认「字段在不在」；渲染端还会再判一次空白（trim 后为空、
 * 拍摄手法五行全空……）。凡是渲染端只会吐出一个空 div 的，这里也当空块，
 * 否则页面上留一个孤零零的小标签，下面什么都没有。
 */
function hasRenderableContent(id: PhotoBlockId, photo: Photo, settings: ExportSettings): boolean {
  if (!blockHasContent(id, photo, settings)) return false;
  const a = photo.status === 'success' ? photo.analysis : undefined;
  switch (id) {
    case 'image':
      return true;
    case 'title':
      return hasText(a?.title) || hasText(photo.fileName);
    case 'story':
      return hasText(a?.story);
    case 'alt':
      return hasText(a?.alt);
    case 'mood':
      return hasText(a?.mood);
    case 'category':
      return hasText(a?.tags?.[0]) || hasText(a?.mood);
    case 'tags':
      return Boolean(a?.tags?.some((t) => hasText(t)));
    case 'exif': {
      const e = photo.exif;
      return Boolean(e && (hasText(e.takenAt) || e.iso != null || e.lens != null));
    }
    case 'params': {
      const p = a?.params;
      return Boolean(p && [p.focalLength, p.aperture, p.shutter, p.iso, p.colorGrade].some((v) => hasText(v)));
    }
    case 'technique': {
      const t = a?.technique;
      return Boolean(t && [t.composition, t.lighting, t.color, t.lens, t.post].some((v) => hasText(v)));
    }
    case 'score':
      return Boolean(a?.score);
    case 'advice':
      return Boolean(a && (a.whyGood?.length ?? 0) + (a.improve?.length ?? 0) + (a.imitate?.length ?? 0) > 0);
    case 'caption':
      return hasText(a?.title) || Boolean(a?.params);
    default:
      return false;
  }
}

/** 有内容的块，按画布先后（row → col）排序 */
export function keepFilledItems(input: Pick<PhotoFlowInput, 'photo' | 'settings' | 'items'>): PhotoBlockId[] {
  const seen = new Set<PhotoBlockId>();
  const out: PhotoBlockId[] = [];
  for (const item of input.items.slice().sort((a, b) => a.row - b.row || a.col - b.col)) {
    if (seen.has(item.id)) continue;
    if (!hasRenderableContent(item.id, input.photo, input.settings)) continue;
    seen.add(item.id);
    out.push(item.id);
  }
  return out;
}

/**
 * 把块切成「行」（只看画布意图，不量尺寸）。
 *
 * 行带独占一行；其余块只要和本行已有的块横向不重叠，就并进这一行 ——
 * 「参数(0..4列) | 标签(8..12列)」并排、「拍摄手法(0..8) | 无障碍(8..12)」并排，
 * 行高取两者较高的那个。这正是画布想表达的两栏，比一列一列往下堆省一半竖向空间，
 * 省下来的高度全部给照片。
 */
function buildRows(ids: PhotoBlockId[], items: PhotoFlowInput['items'], cols: number): PhotoBlockId[][] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const order = new Map(ids.map((id, i) => [id, i]));
  const sorted = ids.slice().sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  const rows: PhotoBlockId[][] = [];
  let open: { ids: PhotoBlockId[]; spans: { a: number; b: number }[] } | null = null;

  for (const id of sorted) {
    const item = byId.get(id)!;
    const a = startOf(item, cols);
    const b = a + spanOf(item, cols);
    if (isBandItem(item, cols)) {
      open = null;
      rows.push([id]);
      continue;
    }
    if (open && !open.spans.some((s) => a < s.b && s.a < b)) {
      open.ids.push(id);
      open.spans.push({ a, b });
      continue;
    }
    open = { ids: [id], spans: [{ a, b }] };
    rows.push(open.ids);
  }
  return rows;
}

/* -------------------------------- 排版 -------------------------------- */

/**
 * 一次完整尝试：量 → 堆 → 返回几何。
 *
 * 这一步只做「给定字号 / 给定照片高 / 给定白名单，排出来多高」，不做取舍；
 * 取舍在 planPhotoFlow 里。
 */
function arrange(input: PhotoFlowInput, pass: Pass): Layout {
  const { cols, contentCm } = input;
  const colCm = contentCm / Math.max(1, cols);
  const aspect = input.aspect > 0 ? input.aspect : 3 / 2;
  const byId = new Map(input.items.map((item) => [item.id, item]));
  const filled = keepFilledItems(input);
  const kept = pass.ids.filter((id) => filled.includes(id));
  const rowIds = buildRows(kept, input.items, cols);

  const imageItem = byId.get('image');
  const figureH = Math.max(MIN_IMAGE_CM, Math.min(pass.figureHCm, pass.limitCm));
  const figureW = Math.max(MIN_IMAGE_CM, Math.min(contentCm - COL_GUTTER_CM, figureH * aspect));

  const textUnit = (id: PhotoBlockId, leftCm: number, widthCm: number): Unit => {
    const w = Math.max(MIN_UNIT_CM, widthCm);
    const m = measureCell({
      id,
      widthCm: w + MEASURE_WIDTH_SLACK_CM,
      fontPt: pass.fontPt,
      photo: input.photo,
      settings: input.settings,
      index: input.index ?? 1,
    });
    return { id, leftCm, widthCm: w, heightCm: m.heightCm, fontPt: pass.fontPt, needCm: m.needCm, inline: m.inline };
  };

  const imageUnit = (leftCm: number): Unit => ({
    id: 'image',
    leftCm,
    widthCm: figureW,
    heightCm: figureH,
    fontPt: 0,
    needCm: figureH,
    inline: false,
  });

  const gapOf = (prev: Unit | undefined, cur: Unit): number =>
    prev ? (prev.id === 'image' || cur.id === 'image' ? FLOW_GAP_NEAR_IMAGE_CM : FLOW_GAP_CM) : 0;

  /** 一栏里几块堆起来的高度（含块间缝） */
  const stackH = (units: Unit[]): number => {
    let h = 0;
    units.forEach((u, i) => {
      h += (i > 0 ? gapOf(units[i - 1], u) + (u.gapExtraCm ?? 0) : 0) + u.heightCm;
    });
    return h;
  };

  /** 一行的高度：同一列里叠着的那几块要算总高，不能只取最高的一块 */
  const rowHeight = (units: Unit[]): number => {
    const groups = new Map<number, Unit[]>();
    for (const u of units) {
      const key = Math.round(u.leftCm * 1000);
      const list = groups.get(key);
      if (list) list.push(u);
      else groups.set(key, [u]);
    }
    let h = 0;
    groups.forEach((list) => {
      h = Math.max(h, stackH(list));
    });
    return h;
  };

  const rows: RowPlan[] = [];
  let r = 0;
  while (r < rowIds.length) {
    const ids = rowIds[r]!;

    if (ids.length === 1 && ids[0] === 'image') {
      const left = leftOf(imageItem!, cols, colCm, contentCm);
      const units: Unit[] = [imageUnit(left)];
      const row: RowPlan = { units, hasImage: true, heightCm: figureH };
      rows.push(row);
      r += 1;

      // 竖构图：照片右边空出一条缝。游标从照片之后往下滑，能塞进缝的窄块收到照片右侧
      // （让掉的空行不占位，宽块留在下面继续走）—— 照片旁边不空着，也不上下穿插。
      const restW = contentCm - (left + figureW) - COL_GUTTER_CM;
      if (aspect < PORTRAIT_ASPECT && restW >= MIN_UNIT_CM) {
        const moved: Unit[] = [];
        let cursor = r;
        while (cursor < rowIds.length && moved.length < 4) {
          const next = rowIds[cursor]!;
          const head = next[0]!;
          if (next.some((id) => id === 'image') || isBandItem(byId.get(head)!, cols)) break;
          // 只拎「本来就在右半栏、宽度塞得进这条缝」的块（评分 / 氛围 / 无障碍…）。
          // 同一行里的正文留在下面继续按自己的宽度排 —— 一行里左右两块各走各的。
          // 不再要求「画布上就在右半栏」：窄的块（参数 / 标签 / 无障碍…）只要宽度进得了缝就上来，
          // 否则照片右边的缝空着、下半页也空着，照片旁边和页面底部一起发白。
          const picked = next.filter((id) => {
            const it = byId.get(id)!;
            return !isBandItem(it, cols) && boxWidthOf(it, cols, colCm) <= restW + 0.3;
          });
          if (!picked.length) {
            cursor += 1; // 这行没有能进缝的块，继续往下找
            continue;
          }
          // 铁律：贴着照片排的块不能把照片挤小。只有缝里还放得下（右侧那栏堆起来
          // 不超过照片本身的高度）才收，否则留在下面 —— 否则照片越排越小，本末倒置。
          const add = picked.map((id) => textUnit(id, left + figureW + COL_GUTTER_CM, restW));
          if (stackH([...moved, ...add]) > figureH + 0.02) {
            cursor += 1;
            continue;
          }
          moved.push(...add);
          const rest = next.filter((id) => !picked.includes(id));
          if (rest.length) {
            rowIds[cursor] = rest;
            cursor += 1;
          } else {
            rowIds.splice(cursor, 1);
          }
        }
        if (moved.length) {
          // 右栏比照片矮一截时，别把块挤在照片上半段：把差额摊到块间缝里，
          // 让右栏一直排到照片底边（每缝最多 1.2cm，再多就散了）。
          const room = figureH - stackH(moved);
          if (moved.length > 1 && room > 0.1) {
            const add = Math.min(1.2, room / (moved.length - 1));
            moved.forEach((u, i) => {
              if (i > 0) u.gapExtraCm = add;
            });
          }
          units.push(...moved);
          row.heightCm = Math.max(figureH, stackH(moved));
        }
      }
      continue;
    }

    if (ids.includes('image')) {
      // 照片和文字同画布行：照片占自己的列宽（不超过画幅自然宽度），其余给文字
      const span = spanOf(imageItem!, cols);
      const laneW = Math.max(MIN_UNIT_CM, Math.min(figureW, span * colCm - COL_GUTTER_CM));
      const units: Unit[] = [{ ...imageUnit(leftOf(imageItem!, cols, colCm, contentCm)), widthCm: laneW }];
      for (const id of ids) {
        if (id === 'image') continue;
        const item = byId.get(id)!;
        units.push(textUnit(id, leftOf(item, cols, colCm, contentCm), boxWidthOf(item, cols, colCm)));
      }
      rows.push({ units, hasImage: true, heightCm: Math.max(figureH, rowHeight(units.filter((u) => u.id !== 'image'))) });
      r += 1;
      continue;
    }

    const units: Unit[] = [];
    for (const id of ids) {
      const item = byId.get(id)!;
      units.push(textUnit(id, leftOf(item, cols, colCm, contentCm), boxWidthOf(item, cols, colCm)));
    }
    rows.push({ units, hasImage: false, heightCm: rowHeight(units) });
    r += 1;
  }

  /** 行与行之间的缝：照片旁收窄 */
  const rowGap = (a: RowPlan, b: RowPlan): number =>
    a.hasImage || b.hasImage ? FLOW_GAP_NEAR_IMAGE_CM : FLOW_GAP_CM;

  // 0.9.0：横排文字（标题 / 图注 / 类别）的左边线必须与照片左边线严格对齐。
  //
  // 画布里标题常被「序号」挤到第二列起（realActual 的 title 在 col 1），算出来比照片
  // 右缩 13mm —— 用户一眼看到的就是「标题没跟图片对齐」。序号块本身已经不再印（0.8.4），
  // 那条缩进因此毫无意义。这里把这几条块的左边界拉回照片左边界，右边界同时拉到版心右侧；
  // 宽度变大后按新宽度重新量一次高度（只会更矮，绝不会把字裁掉）。
  const ALIGN_WITH_IMAGE = new Set<PhotoBlockId>(['title', 'caption', 'category']);
  const imgUnit = rows.flatMap((r) => r.units).find((u) => u.id === 'image');
  if (imgUnit) {
    const alignLeft = imgUnit.leftCm;
    const alignWidth = Math.max(MIN_UNIT_CM, contentCm - alignLeft);
    for (const row of rows) {
      if (row.units.length !== 1) continue;
      const unit = row.units[0]!;
      if (!ALIGN_WITH_IMAGE.has(unit.id)) continue;
      if (unit.leftCm <= alignLeft + 0.01) continue;
      const aligned = textUnit(unit.id, alignLeft, alignWidth);
      row.units[0] = aligned;
      row.heightCm = Math.max(aligned.heightCm, 0.1);
    }
  }

  const naturalBottom = (): number => {
    let h = 0;
    rows.forEach((row, i) => {
      h += (i > 0 ? rowGap(rows[i - 1]!, row) : 0) + row.heightCm;
    });
    return h;
  };

  // 余量分给块间距：每个缝最多 +0.6cm，剩下的留页底（照片在 planPhotoFlow 里已经先吃过）
  const gapCount = Math.max(0, rows.length - 1);
  const slack = Math.max(0, pass.limitCm - naturalBottom());
  const gapExtra = pass.distribute && gapCount > 0 ? Math.min(GAP_SLACK_MAX_CM, slack / gapCount) : 0;

  const cells: PhotoFlowCell[] = [];
  let top = 0;
  rows.forEach((row, i) => {
    if (i > 0) top += rowGap(rows[i - 1]!, row) + gapExtra;
    // 同一行里横向不重叠的块各自从行顶开始；落进同一列的（竖图右侧那几块）往下堆
    const columns = new Map<number, Unit[]>();
    for (const u of row.units) {
      const key = Math.round(u.leftCm * 1000);
      const list = columns.get(key);
      if (list) list.push(u);
      else columns.set(key, [u]);
    }
    columns.forEach((list) => {
      let y = top;
      let prev: Unit | undefined;
      for (const u of list) {
        y += gapOf(prev, u) + (u.gapExtraCm ?? 0);
        cells.push({
          id: u.id,
          leftCm: u.leftCm,
          topCm: y,
          widthCm: u.widthCm,
          heightCm: u.heightCm,
          fontPt: u.fontPt,
          needCm: u.needCm,
          inline: u.inline,
        });
        y += u.heightCm;
        prev = u;
      }
    });
    top += row.heightCm;
  });

  const img = cells.find((c) => c.id === 'image');
  return { cells, bottomCm: top, figureCm: img ? img.heightCm : 0 };
}

/**
 * 自适应重排入口：给一页照片排出每一块的精确矩形。
 *
 * 照片和文字抢同一页的竖向空间，顺序是「文字按当前字号排下 → 照片吃掉剩下的」：
 *   1. 先按「照片只有 3cm」量一遍，得到其余内容的真实高度；
 *   2. 照片高度 = 版心高 − 其余内容高，夹在 [3cm, 62% 版心高、按画幅撑满版心宽的自然高度] 之间；
 *   3. 字号从 10.5 往下试，第一个能让照片到达「好看」下限（32% 版心高）的就用；
 *      都到不了就取照片最大的那一档；
 *   4. 一页装不下（连最小字号都不行）才按价目表让块，先让附注（无障碍 / EXIF / 氛围 / 标签），
 *      正文、参数、拍摄手法最后动；
 *   5. 让到底还装不下就标 fits:false，调用方退回画布几何。
 */
export function planPhotoFlow(input: PhotoFlowInput): PhotoFlowPlan {
  const limitCm = Math.max(4, input.pageHeightCm);
  const contentCm = input.contentCm;
  const aspect = input.aspect > 0 ? input.aspect : 3 / 2;
  const all = keepFilledItems(input);
  const cap = Math.min(limitCm, limitCm * IMAGE_MAX_RATIO);
  // 按画幅撑满版心宽所需的照片高度；再高只是留白
  const naturalH = contentCm / aspect;
  const targetCm = Math.max(MIN_IMAGE_CM + 0.6, limitCm * IMAGE_TARGET_RATIO);

  /**
   * 给定字号与白名单：照片能长到多高。
   *
   * 不能「量一次就定」：照片一变大，右边那条缝也会变高，原本排到下面的窄块会被吸上来，
   * 页面整体反而更矮 —— 于是又还能再长高一点。这里反复「量 → 用余量长高 → 再量」，
   * 直到没有余量或顶到 62% 上限（单调增长，几轮就收敛）。
   */
  const roomFor = (fontPt: number, ids: PhotoBlockId[]): { figureH: number; out: Layout } => {
    const ceiling = Math.min(cap, naturalH);
    let figureH = MIN_IMAGE_CM;
    for (let round = 0; round < 5; round += 1) {
      const probe = arrange(input, { fontPt, ids, limitCm, figureHCm: figureH, distribute: false });
      const grow = limitCm - probe.bottomCm;
      if (grow <= 0.05) break;
      const next = Math.min(ceiling, figureH + grow);
      if (next - figureH <= 0.05) {
        figureH = next;
        break;
      }
      figureH = next;
    }
    return { figureH, out: arrange(input, { fontPt, ids, limitCm, figureHCm: figureH, distribute: false }) };
  };

  type Cand = { fontPt: number; figureH: number; drops: number; out: Layout };
  const cands: Cand[] = [];
  const smallest = FONT_LADDER[FONT_LADDER.length - 1]!;
  for (let level = 0; level <= DROP_ORDER.length; level += 1) {
    const gone = DROP_ORDER.slice(0, level);
    const ids = all.filter((id) => !gone.includes(id));
    if (!ids.includes('image')) break;
    for (const fontPt of FONT_LADDER) {
      const { figureH, out } = roomFor(fontPt, ids);
      if (out.bottomCm <= limitCm + 0.02) cands.push({ fontPt, figureH, drops: level, out });
    }
  }

  const emit = (pick: Cand): PhotoFlowPlan => {
    const gone = DROP_ORDER.slice(0, pick.drops).filter((id) => all.includes(id));
    const ids = all.filter((id) => !gone.includes(id));
    const out = arrange(input, { fontPt: pick.fontPt, ids, limitCm, figureHCm: pick.figureH, distribute: true });
    return finish(input, out, pick.fontPt, gone, limitCm);
  };

  // A 档：只在「附注」（无障碍 / EXIF / 氛围 / 标签）里让就能装下 —— 这时字号优先，
  // 正文 / 参数 / 拍摄手法一律保住。
  const notesPool = cands.filter((c) => c.drops <= NOTE_DROP_LIMIT);
  if (notesPool.length) {
    // 阅读感下限：正文不小于 9.5pt；只有连 9.5pt 都排不进一页才允许掉到 8.5pt
    const readable = notesPool.filter((c) => c.fontPt >= READABLE_FONT_PT);
    const pool = readable.length ? readable : notesPool;
    // 基准：最大字号、最少让块的那一档（保住阅读感与信息量）
    const base = pool.slice().sort((a, b) => b.fontPt - a.fontPt || a.drops - b.drops || b.figureH - a.figureH)[0]!;
    // 照片最大能到多高（全部字号里最好的那档）
    const biggest = notesPool.slice().sort((a, b) => b.figureH - a.figureH)[0]!;
    // 只有照片实打实大出 IMAGE_GAIN_CM、且大到值得看，才值得为它让附注 / 降字号
    const worthIt = biggest.figureH - base.figureH >= IMAGE_GAIN_CM && biggest.figureH >= targetCm;
    if (!worthIt) return emit(base);
    // 值得的话，也不是一味把字缩到最小：在「照片至少达到目标的 88%、且不低于最大值的 88%」
    // 的档位里挑字号最大的那一档 —— 照片够大，字也还看得清。
    const floor = Math.max(targetCm, biggest.figureH * 0.88);
    const good = notesPool
      .filter((c) => c.figureH >= floor)
      .sort((a, b) => b.fontPt - a.fontPt || a.drops - b.drops || b.figureH - a.figureH)[0];
    return emit(good ?? biggest);
  }

  // B 档：附注让光了还装不下（页面内容实在太多）。这时宁可字号小一点，也不删正文类内容：
  // 「拍摄手法 / 参数」突然从页面消失，比字小一档更像排坏了。
  const base2 = cands.slice().sort((a, b) => a.drops - b.drops || b.fontPt - a.fontPt || b.figureH - a.figureH)[0]!;
  if (base2) return emit(base2);

  // 让到底都装不下：标 fits:false，调用方退回画布几何
  const last = arrange(input, {
    fontPt: smallest,
    ids: all,
    limitCm,
    figureHCm: Math.min(cap, naturalH),
    distribute: false,
  });
  return { ...finish(input, last, smallest, [], limitCm), fits: false };
}

function finish(input: PhotoFlowInput, out: Layout, fontPt: number, dropped: PhotoBlockId[], limitCm: number): PhotoFlowPlan {
  const filled = keepFilledItems(input);
  const empty = input.items.map((item) => item.id).filter((id) => !filled.includes(id) && id !== 'index');
  const img = out.cells.find((c) => c.id === 'image');
  const imageItem = input.items.find((item) => item.id === 'image');
  const aspect = input.aspect > 0 ? input.aspect : 3 / 2;
  return {
    cells: out.cells,
    bottomCm: out.bottomCm,
    imageHeightCm: img ? img.heightCm : 0,
    imageWidthCm: img ? img.widthCm : 0,
    imageAlignedLeft: aspect < PORTRAIT_ASPECT || (imageItem ? isLeftSide(imageItem, input.cols) : true),
    dropped,
    empty,
    gapCm: FLOW_GAP_CM,
    bottomGapCm: Math.max(0, limitCm - out.bottomCm),
    fontPt,
    fits: out.bottomCm <= limitCm + 0.02,
  };
}
