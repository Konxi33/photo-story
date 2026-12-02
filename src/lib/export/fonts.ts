// src/lib/export/fonts.ts

import type { IRunOptions } from 'docx';

import { bodyFontOption, headFontOption, type BookBodyFont } from './bookStyle';
import { FONT_FALLBACK_HINT, type WordFontSpec } from '@/config/wordLayout';

type DocxFont = Exclude<IRunOptions['font'], string | undefined>;

/**
 * 0.8.8：整本书的字体选择。
 *
 * 用户说「可选字体太少、基本都是宋体」—— 因为 0.6.3 只给正文与标题各留了一个
 * 选择口（bodyFont / headFont），而封面、章节扉页、总览、附录、页眉页脚这些渲染器
 * 直接拿 `WORD_FONTS` 常量去 buildRunStyle，永远落在默认的宋体上。
 *
 * 这里改成「一次导出 = 一套字体」：buildDocument 开头调用 configureExportFonts(settings)，
 * 之后所有 buildRunStyle 都照这套字体出字。样式规格里 sizePt/bold 已经能区分
 * 「标题级」与「正文级」（与 body.ts 的 fontOf 同一判据），所以不需要改 8 个函数的签名。
 */
let currentBodyFace: { word: string; latin: string } | null = null;
let currentHeadFace: { word: string; latin: string } | null = null;

export function configureExportFonts(settings?: {
  bodyFont?: BookBodyFont;
  headFont?: BookBodyFont;
}): void {
  const body = bodyFontOption(settings?.bodyFont);
  const head = headFontOption(settings?.headFont);
  currentBodyFace = { word: body.word, latin: body.latin };
  currentHeadFace = { word: head.word, latin: head.latin };
}

/** 标题级：字号 ≥14pt 且加粗 —— 与 body.ts 的 fontOf 判据保持一致 */
export function isHeadFontSpec(spec: WordFontSpec): boolean {
  return Boolean(spec.bold && spec.sizePt >= 14);
}

export function buildRunFont(spec: WordFontSpec): DocxFont {
  const isHead = isHeadFontSpec(spec);
  const face = isHead ? currentHeadFace : currentBodyFace;
  return {
    ascii: face?.latin ?? spec.latin,
    hAnsi: face?.latin ?? spec.latin,
    eastAsia: face?.word ?? spec.eastAsia,
    hint: FONT_FALLBACK_HINT,
  } as DocxFont;
}

export interface RunStyleOptions {
  color?: string;
  bold?: boolean;
  sizeHalfPt?: number;
}

export function buildRunStyle(spec: WordFontSpec, options: RunStyleOptions = {}): IRunOptions {
  return {
    font: buildRunFont(spec),
    size: options.sizeHalfPt ?? spec.sizeHalfPt,
    bold: options.bold ?? spec.bold,
    color: options.color,
  };
}
