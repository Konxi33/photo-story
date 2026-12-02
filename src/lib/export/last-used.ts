// src/lib/export/last-used.ts
// 0.9.0：记住上次的导出选择。
//
// 以前每次打开导出面板都回到默认（Word、不体检、没选方案），常印稿子的人
// 每印一次都要把同样三项再点一遍。这里把上次用的格式、同时导出组合、
// 体检开关、最近套用的方案、文件名模板记在 localStorage（不占 kv，也不进项目存档）。
//
// 存的都是纯数据，读的时候一律做合法性校验 —— 手改过 localStorage 或旧版本留下的
// 值不能把对话框搞崩。

'use client';

import {
  DEFAULT_FILE_NAME_TEMPLATE,
  type FileNameFormat,
} from '@/lib/export/file-name';

export type ExportFormat = FileNameFormat;

export const LAST_CHOICE_KEY = 'ps:export-last';

export interface LastExportChoice {
  /** 主格式（单选那三个） */
  format: ExportFormat;
  /** 「同时导出」里勾的其它格式（不含主格式；顺序就是执行顺序） */
  also: ExportFormat[];
  /** 导出后是否体检 */
  audit: boolean;
  /** 最近套用的方案 id（内置或用户方案） */
  presetId?: string;
  /** 文件名模板 */
  fileNameTemplate?: string;
}

export const DEFAULT_LAST_CHOICE: LastExportChoice = {
  format: 'docx',
  also: [],
  audit: true,
  presetId: undefined,
  fileNameTemplate: DEFAULT_FILE_NAME_TEMPLATE,
};

function isFormat(value: unknown): value is ExportFormat {
  return value === 'docx' || value === 'pptx' || value === 'pdf';
}

/** 校验并补齐：坏字段各自回默认，不影响其余字段 */
export function normalizeLastChoice(raw: unknown): LastExportChoice {
  const row = (raw && typeof raw === 'object' ? raw : {}) as Partial<LastExportChoice>;
  const format = isFormat(row.format) ? row.format : DEFAULT_LAST_CHOICE.format;
  const also = Array.isArray(row.also)
    ? Array.from(new Set(row.also.filter(isFormat))).filter((item) => item !== format)
    : [];
  return {
    format,
    also,
    audit: row.audit !== false,
    presetId: typeof row.presetId === 'string' && row.presetId ? row.presetId : undefined,
    fileNameTemplate:
      typeof row.fileNameTemplate === 'string' && row.fileNameTemplate.trim()
        ? row.fileNameTemplate.trim().slice(0, 60)
        : DEFAULT_FILE_NAME_TEMPLATE,
  };
}

/** 从 localStorage 读；隐私模式 / 无 window 时回默认 */
export function readLastChoice(): LastExportChoice {
  if (typeof window === 'undefined') return DEFAULT_LAST_CHOICE;
  try {
    const text = window.localStorage.getItem(LAST_CHOICE_KEY);
    if (!text) return DEFAULT_LAST_CHOICE;
    return normalizeLastChoice(JSON.parse(text));
  } catch {
    return DEFAULT_LAST_CHOICE;
  }
}

/** 写回；失败静默（存不下不影响这次导出） */
export function writeLastChoice(patch: Partial<LastExportChoice>): void {
  if (typeof window === 'undefined') return;
  try {
    const next = normalizeLastChoice({ ...readLastChoice(), ...patch });
    window.localStorage.setItem(LAST_CHOICE_KEY, JSON.stringify(next));
  } catch {
    /* 忽略 */
  }
}

/** 真正要跑的几个格式：主格式在第一个，其余按勾选顺序，去重 */
export function exportQueue(choice: Pick<LastExportChoice, 'format' | 'also'>): ExportFormat[] {
  return [choice.format, ...choice.also.filter((item) => item !== choice.format)];
}

/** 格式中文名（下拉、进度、历史列表共用） */
export const FORMAT_TEXT: Record<ExportFormat, string> = {
  docx: 'Word',
  pptx: 'PPT',
  pdf: 'PDF',
};
