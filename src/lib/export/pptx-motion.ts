// src/lib/export/pptx-motion.ts
//
// 0.9.1：给导出的 PPT 加「真能放映」的动效。
//
// 背景：`public/vendor/pptxgen.bundle.js` 这份 pptxgenjs 完全没有动效能力 ——
// 在 bundle 里搜 `p:transition` / `advTm` / `p:timing` / `showPr` 全是 0 处。
// 所以动效不能走它的 API，只能在 `pptx.write()` 之后把 zip 拆开、改 XML、再打回去。
//
// 做三件事：
//   1. 每页加转场（淡入 / 推入），带 `advTm` —— 自动翻页就靠它；
//   2. 照片缓慢推近（Ken Burns），文字分步淡入；
//   3. 可选的循环放映（presProps.xml 里的 showPr loop="1"）。
//
// schema 顺序是硬约束：`p:sld` 的子元素必须 `cSld → clrMapOvr → transition → timing → extLst`，
// 插错位置 PowerPoint 打开就报「修复」。下面所有插入点都按这个顺序来。

import { unzipSync, zipSync, type Zippable } from 'fflate';

/** 动效档位：不动 / 克制（默认）/ 电影感 */
export type PptMotionLevel = 'none' | 'subtle' | 'cinematic';

export interface PptMotionOptions {
  level?: PptMotionLevel;
  /** 每页停留秒数；0 或未填 = 不自动翻页（放映时手动点） */
  autoAdvanceSec?: number;
  /** 放映到最后一页后循环回第一页 */
  loop?: boolean;
}

/** 默认档位：克制 —— 幻灯片本来就要能动，但不能晃眼睛 */
export const DEFAULT_MOTION_LEVEL: PptMotionLevel = 'subtle';

const NS_MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P14 = 'http://schemas.microsoft.com/office/powerpoint/2010/main';

/** 一页要动的形状：编号 + 类型 */
export interface SlideShape {
  id: number;
  kind: 'pic' | 'text';
}

/** 从 `p:spTree` 里按文档顺序取形状 id（标题在前、图片在中，正好是讲稿的阅读顺序） */
export function collectSlideShapes(slideXml: string): SlideShape[] {
  const found: { at: number; shape: SlideShape }[] = [];
  const picRe = /<p:pic\b[\s\S]*?<p:cNvPr\s+id="(\d+)"/g;
  const spRe = /<p:sp\b[\s\S]*?<p:cNvPr\s+id="(\d+)"/g;
  for (const match of slideXml.matchAll(picRe)) {
    found.push({ at: match.index ?? 0, shape: { id: Number(match[1]), kind: 'pic' } });
  }
  for (const match of slideXml.matchAll(spRe)) {
    found.push({ at: match.index ?? 0, shape: { id: Number(match[1]), kind: 'text' } });
  }
  return found.sort((a, b) => a.at - b.at).map((item) => item.shape);
}

type TransitionKind = 'fade' | 'pushLeft' | 'pushUp';

interface MotionProfile {
  transitionMs: number;
  kenBurnsTo: number;
  /** 文字之间的错开时长（ms） */
  textStepMs: number;
  textFadeMs: number;
}

const PROFILES: Record<Exclude<PptMotionLevel, 'none'>, MotionProfile> = {
  // 克制：只淡入，图片慢慢推近 3.5%，标题与正文隔 180ms 出来
  // （千分比：100000 = 原大，103500 = 放大 3.5%）
  subtle: { transitionMs: 700, kenBurnsTo: 103500, textStepMs: 180, textFadeMs: 550 },
  // 电影感：转场放慢，图片推 6%，文字间隔拉大 —— 放映时像片头
  cinematic: { transitionMs: 1300, kenBurnsTo: 106000, textStepMs: 320, textFadeMs: 800 },
};

/**
 * 转场怎么排：全书以淡入为主，偶尔一记「推入」换气。
 * 第 1 页（封面）永远淡入，每隔 4 页推一次 —— 比每页都推稳。
 */
export function transitionFor(level: PptMotionLevel, slideIndex: number): TransitionKind {
  if (level === 'cinematic' && slideIndex > 0 && slideIndex % 4 === 0) return 'pushUp';
  if (level === 'cinematic' && slideIndex > 0 && slideIndex % 7 === 0) return 'pushLeft';
  return 'fade';
}

function transitionBody(kind: TransitionKind): string {
  switch (kind) {
    case 'pushLeft':
      return '<p:push dir="l"/>';
    case 'pushUp':
      return '<p:push dir="u"/>';
    default:
      return '<p:fade thruBlk="0"/>';
  }
}

/**
 * `<p:transition>` 片段。
 * 用 mc:AlternateContent 包一层：2010+ 的 PowerPoint 读 `p14:dur`（毫秒），
 * 老版本退回 `spd`（slow/med/fast），两个都认得，不会因为未知属性报修复。
 */
export function buildTransitionXml(input: {
  level: PptMotionLevel;
  slideIndex: number;
  advanceMs?: number;
}): string {
  if (input.level === 'none' && !input.advanceMs) return '';
  const profile = input.level === 'none' ? PROFILES.subtle : PROFILES[input.level];
  const body = transitionBody(input.level === 'none' ? 'fade' : transitionFor(input.level, input.slideIndex));
  const dur = input.level === 'none' ? Math.round(profile.transitionMs * 0.6) : profile.transitionMs;
  const spd = dur >= 1200 ? 'slow' : dur >= 600 ? 'med' : 'fast';
  const adv = input.advanceMs ? ` advTm="${Math.max(1000, Math.round(input.advanceMs))}"` : '';
  return (
    `<mc:AlternateContent xmlns:mc="${NS_MC}">` +
    `<mc:Choice xmlns:p14="${NS_P14}" Requires="p14">` +
    `<p:transition spd="${spd}" p14:dur="${dur}"${adv}>${body}</p:transition>` +
    `</mc:Choice>` +
    `<mc:Fallback><p:transition spd="${spd}"${adv}>${body}</p:transition></mc:Fallback>` +
    `</mc:AlternateContent>`
  );
}

interface EffectSpec {
  spid: number;
  kind: 'pic' | 'text';
  /** 相对本页开始的延迟（ms） */
  delayMs: number;
  durationMs: number;
  /** 图片的缩放终值（千分比，100000 = 原大） */
  scaleTo?: number;
}

function setVisibilityXml(id: string, spid: number): string {
  return (
    `<p:set><p:cBhvr><p:cTn id="${id}" dur="1" fill="hold">` +
    `<p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>` +
    `<p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl>` +
    `<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst>` +
    `</p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>`
  );
}

function effectXml(spec: EffectSpec, ids: { par: number; inner: number[] }): string {
  const fade = (dur: number, id: number): string =>
    `<p:animEffect transition="in" filter="fade"><p:cBhvr>` +
    `<p:cTn id="${id}" dur="${Math.max(120, Math.round(dur))}"/>` +
    `<p:tgtEl><p:spTgt spid="${spec.spid}"/></p:tgtEl></p:cBhvr></p:animEffect>`;

  if (spec.kind === 'pic' && spec.scaleTo && spec.scaleTo > 100000) {
    // 缓慢推近：presetID 23 = 放大，动画属性是 ppt_w / ppt_h。
    // 用 animScale 更省 XML，PowerPoint / WPS 都认。
    // 注意 cTn id 全树不能重复 —— 淡入和缩放各占一个 id。
    const scale =
      `<p:animScale><p:cBhvr><p:cTn id="${ids.inner[2]}" dur="${Math.round(spec.durationMs)}" fill="hold"/>` +
      `<p:tgtEl><p:spTgt spid="${spec.spid}"/></p:tgtEl></p:cBhvr>` +
      `<p:from x="100000" y="100000"/><p:to x="${spec.scaleTo}" y="${spec.scaleTo}"/></p:animScale>`;
    return (
      `<p:par><p:cTn id="${ids.par}" presetID="23" presetClass="entr" presetSubtype="16" fill="hold" grpId="0" nodeType="withEffect">` +
      `<p:stCondLst><p:cond delay="${Math.round(spec.delayMs)}"/></p:stCondLst><p:childTnLst>` +
      setVisibilityXml(String(ids.inner[0]), spec.spid) +
      fade(300, ids.inner[1]) +
      scale +
      `</p:childTnLst></p:cTn></p:par>`
    );
  }

  return (
    `<p:par><p:cTn id="${ids.par}" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" grpId="0" nodeType="withEffect">` +
    `<p:stCondLst><p:cond delay="${Math.round(spec.delayMs)}"/></p:stCondLst><p:childTnLst>` +
    setVisibilityXml(String(ids.inner[0]), spec.spid) +
    fade(spec.durationMs, ids.inner[1]) +
    `</p:childTnLst></p:cTn></p:par>`
  );
}

/**
 * `<p:timing>` 片段：照片先出来并慢慢推近，文字按阅读顺序一档一档淡入。
 * 整段挂在 `<p:cond evt="onBegin">` 上 —— 翻到这一页就自己播，放映时不用点。
 */
export function buildTimingXml(input: {
  level: PptMotionLevel;
  shapes: SlideShape[];
  slideDurationMs?: number;
}): string {
  if (input.level === 'none') return '';
  const profile = PROFILES[input.level];
  const shapes = input.shapes.slice(0, 8);
  if (shapes.length === 0) return '';

  const kenBurnsMs = Math.max(4000, Math.min(20000, input.slideDurationMs ?? 8000));
  let nextId = 5;
  const effects: string[] = [];
  let textSeen = 0;

  for (const shape of shapes) {
    const delayMs = shape.kind === 'pic' ? 120 : 260 + textSeen * profile.textStepMs;
    const durationMs = shape.kind === 'pic' ? kenBurnsMs : profile.textFadeMs;
    const par = nextId;
    const inner = [nextId + 1, nextId + 2, nextId + 3];
    nextId += 4;
    effects.push(
      effectXml(
        {
          spid: shape.id,
          kind: shape.kind,
          delayMs,
          durationMs,
          scaleTo: shape.kind === 'pic' ? profile.kenBurnsTo : undefined,
        },
        { par, inner },
      ),
    );
    if (shape.kind === 'text') textSeen += 1;
  }

  const builds = shapes
    .map((shape) => `<p:bldP spid="${shape.id}" grpId="0" animBg="1"/>`)
    .join('');

  return (
    `<p:timing><p:tnLst><p:par>` +
    `<p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>` +
    `<p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>` +
    // 外层：进入本页就触发整条序列
    `<p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/>` +
    `<p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond></p:stCondLst><p:childTnLst>` +
    `<p:par><p:cTn id="4" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>` +
    effects.join('') +
    `</p:childTnLst></p:cTn></p:par>` +
    `</p:childTnLst></p:cTn></p:par>` +
    `</p:childTnLst></p:cTn>` +
    `<p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst>` +
    `<p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst>` +
    `</p:seq></p:childTnLst></p:cTn></p:par></p:tnLst>` +
    `<p:bldLst>${builds}</p:bldLst></p:timing>`
  );
}

/**
 * 把转场 + 动画插进一页 slide XML。
 * 已有的 transition / timing 会被替换（重导一次不会叠加）。
 */
export function addMotionToSlide(input: {
  slideXml: string;
  level: PptMotionLevel;
  slideIndex: number;
  advanceMs?: number;
  slideDurationMs?: number;
}): string {
  if (input.level === 'none' && !input.advanceMs) return input.slideXml;

  let xml = input.slideXml.replace(/<mc:AlternateContent\b[\s\S]*?<\/mc:AlternateContent>/g, (chunk) =>
    /<p:transition\b/.test(chunk) ? '' : chunk,
  );
  xml = xml.replace(/<p:transition\b[\s\S]*?<\/p:transition>/g, '');
  xml = xml.replace(/<p:transition\b[^>]*\/>/g, '');
  xml = xml.replace(/<p:timing>[\s\S]*?<\/p:timing>/g, '');

  const transition = buildTransitionXml({
    level: input.level,
    slideIndex: input.slideIndex,
    advanceMs: input.advanceMs,
  });
  const timing = buildTimingXml({
    level: input.level,
    shapes: collectSlideShapes(xml),
    slideDurationMs: input.slideDurationMs,
  });

  // 插入点：clrMapOvr 之后（schema 要求 cSld → clrMapOvr → transition → timing → extLst）
  const anchor = xml.match(/<p:clrMapOvr>[\s\S]*?<\/p:clrMapOvr>/);
  if (anchor) {
    return xml.replace(anchor[0], `${anchor[0]}${transition}${timing}`);
  }
  // 没有 clrMapOvr 的罕见情况：退回到 </p:cSld> 之后
  return xml.replace('</p:cSld>', `</p:cSld>${transition}${timing}`);
}

/** presProps.xml 里写入循环放映；不循环就把 showPr 去掉，回到默认 */
export function applyShowPr(presPropsXml: string, loop: boolean): string {
  let xml = presPropsXml.replace(/<p:showPr\b[\s\S]*?(?:<\/p:showPr>|\/>)/g, '');
  if (!loop) return xml;
  // 根节点没声明 a: 前缀时（别的生成器可能这样写），在 showPr 自己身上补一份
  const rootTag = xml.match(/<p:presentationPr\b[^>]*>/)?.[0] ?? '';
  const needA = !/xmlns:a=/.test(rootTag);
  const showPr =
    `<p:showPr${needA ? ` xmlns:a="${NS_A}"` : ''} loop="1" showNarration="1"><p:browse/><p:sldAll/>` +
    '<p:penClr><a:prstClr val="red"/></p:penClr></p:showPr>';
  // pptxgen 导出的 presProps 是自闭合的 `<p:presentationPr .../>`，必须先把根节点展开，
  // 否则会拼出两个根节点、PowerPoint 直接报文件损坏。
  if (/<p:presentationPr\b[^>]*\/>/.test(xml)) {
    xml = xml.replace(/<p:presentationPr\b([^>]*)\/>/, `<p:presentationPr$1>${showPr}</p:presentationPr>`);
  } else {
    xml = xml.replace(/(<p:presentationPr\b[^>]*>)/, `$1${showPr}`);
  }
  return xml;
}

/** 从 presentation.xml 里的 sldIdLst 拿到页序（第 1 页是最先放的） */
export function slideOrderFromPresentation(input: {
  presentationXml: string;
  presentationRelsXml: string;
}): string[] {
  const rels = new Map<string, string>();
  for (const match of input.presentationRelsXml.matchAll(
    /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g,
  )) {
    rels.set(match[1], match[2]);
  }
  const out: string[] = [];
  for (const match of input.presentationXml.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)) {
    const target = rels.get(match[1]);
    if (target) out.push(`ppt/${target.replace(/^\.?\//, '')}`);
  }
  return out;
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * 入口：把一个 pptx Blob 拆开、加动效、再打回 Blob。
 * 拆包失败（不是合法 zip）就原样返回，绝不因为「加动效」把导出搞失败。
 */
export async function applyPptxMotion(blob: Blob, options: PptMotionOptions = {}): Promise<Blob> {
  const level = options.level ?? DEFAULT_MOTION_LEVEL;
  const advanceSec = Math.max(0, Number(options.autoAdvanceSec ?? 0));
  const loop = options.loop === true;
  if (level === 'none' && advanceSec <= 0 && !loop) return blob;

  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  } catch {
    return blob;
  }

  const decoder = new TextDecoder('utf-8');
  const read = (path: string): string => {
    const data = files[path];
    return data ? decoder.decode(data) : '';
  };

  const presentationXml = read('ppt/presentation.xml');
  const relsXml = read('ppt/_rels/presentation.xml.rels');
  const order = slideOrderFromPresentation({
    presentationXml,
    presentationRelsXml: relsXml,
  });
  const advanceMs = advanceSec > 0 ? Math.round(advanceSec * 1000) : undefined;
  const slideDurationMs = advanceMs ?? Math.max(5000, level === 'cinematic' ? 9000 : 6500);

  // 没有拿到页序（老格式 / rels 异常）时按文件名序号兜底
  const slidePaths =
    order.length > 0
      ? order
      : Object.keys(files)
          .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
          .sort((a, b) => {
            const na = Number(a.match(/(\d+)\.xml$/)?.[1] ?? 0);
            const nb = Number(b.match(/(\d+)\.xml$/)?.[1] ?? 0);
            return na - nb;
          });

  slidePaths.forEach((path, index) => {
    const data = files[path];
    if (!data) return;
    files[path] = encode(
      addMotionToSlide({
        slideXml: decoder.decode(data),
        level,
        slideIndex: index,
        advanceMs,
        slideDurationMs,
      }),
    );
  });

  if (files['ppt/presProps.xml']) {
    const patched = applyShowPr(read('ppt/presProps.xml'), loop);
    files['ppt/presProps.xml'] = encode(patched);
  }

  const zippable: Zippable = {};
  for (const [name, data] of Object.entries(files)) {
    // 图片/媒体已经是压缩格式，再压一遍只是白烧 CPU
    zippable[name] = [data, { level: /^ppt\/media\//.test(name) ? 0 : 6 }];
  }
  const packed = zipSync(zippable);
  return new Blob([packed as unknown as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
}
