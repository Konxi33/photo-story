// src/lib/export/history.ts
// 0.9.0：导出历史（`ps:export-history`）。
//
// 解决的问题：导完对话框就关了，窗一关「上次那份 PDF 存哪了」就再也想不起来；
// 隔天想「照上次那套设置再印一份」也只能凭记忆一项项重新勾。
// 这里存最近 30 条，每条带文件路径、页数、张数和当时的整套设置，
// UI 上可以直接定位文件、复制路径、或者照原样再导一次。
//
// 纯逻辑（pushHistory / dedupeHistory / trimHistory / isOlderThan）与 kv 读写分开，
// 前者可以在单测里直接验。

'use client';

import { KvRepository } from '@/lib/db';
import type { ExportSettings } from '@/types/domain';

export const HISTORY_KEY = 'ps:export-history';

/** 最多留多少条 */
export const HISTORY_LIMIT = 30;

export type HistoryFormat = 'docx' | 'pptx' | 'pdf';

export interface ExportHistoryEntry {
  ts: number;
  projectId: string;
  projectName: string;
  format: HistoryFormat;
  fileName: string;
  /** 桌面版写了固定目录才有；浏览器下载时为 undefined */
  filePath?: string;
  pages?: number;
  photoCount: number;
  ok: boolean;
  error?: string;
  /** 0.9.0：照原样再导一次要用 —— 失败的那条也有，方便「重试」 */
  settings?: ExportSettings;
}

function okFormat(value: unknown): value is HistoryFormat {
  return value === 'docx' || value === 'pptx' || value === 'pdf';
}

/** 一条记录的最小完整性检查：字段缺太多（旧版本 / 手改过 kv）的直接丢 */
export function normalizeEntry(raw: unknown): ExportHistoryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Partial<ExportHistoryEntry>;
  if (!okFormat(row.format)) return null;
  if (typeof row.fileName !== 'string' || !row.fileName) return null;
  if (typeof row.ts !== 'number' || !Number.isFinite(row.ts)) return null;
  const entry: ExportHistoryEntry = {
    ts: row.ts,
    projectId: typeof row.projectId === 'string' ? row.projectId : '',
    projectName: typeof row.projectName === 'string' ? row.projectName : '未命名项目',
    format: row.format,
    fileName: row.fileName,
    photoCount: typeof row.photoCount === 'number' ? row.photoCount : 0,
    ok: row.ok !== false,
  };
  if (typeof row.filePath === 'string' && row.filePath) entry.filePath = row.filePath;
  if (typeof row.pages === 'number' && Number.isFinite(row.pages)) entry.pages = row.pages;
  if (typeof row.error === 'string' && row.error) entry.error = row.error;
  if (row.settings) entry.settings = row.settings;
  return entry;
}

/**
 * 去重键：同一次导出重试成功，应该是「一条记录被替换」，而不是列表里一条失败一条成功。
 * 同一项目、同一格式、同一路径 / 同文件名、60 秒内视为同一条。
 */
const DEDUPE_WINDOW_MS = 60_000;

function isSameRun(a: ExportHistoryEntry, b: ExportHistoryEntry): boolean {
  if (a.projectId !== b.projectId || a.format !== b.format) return false;
  if (Math.abs(a.ts - b.ts) > DEDUPE_WINDOW_MS) return false;
  // 两边都有路径才比路径；一边是浏览器下载（没路径）时退回比文件名 ——
  // 否则「失败时没写盘、重试才写盘」会被当成两次不同的导出。
  if (a.filePath && b.filePath) return a.filePath === b.filePath;
  return a.fileName === b.fileName;
}

/** 新记录插到最前面；与已有记录同一次导出的，用新的替换（保留新记录的位置信息） */
export function dedupeHistory(
  incoming: ExportHistoryEntry,
  rows: ExportHistoryEntry[],
): ExportHistoryEntry[] {
  return [incoming, ...rows.filter((row) => !isSameRun(row, incoming))];
}

/** 只留最近 30 条（按 ts 降序排好，ts 一样时后进来的排前面） */
export function trimHistory(rows: ExportHistoryEntry[], limit = HISTORY_LIMIT): ExportHistoryEntry[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.ts - a.row.ts || a.index - b.index)
    .slice(0, Math.max(0, limit))
    .map((item) => item.row);
}

/** 给 UI 用的一步到位：插、去重、裁剪 */
export function pushHistory(
  rows: ExportHistoryEntry[],
  incoming: ExportHistoryEntry,
  limit = HISTORY_LIMIT,
): ExportHistoryEntry[] {
  return trimHistory(dedupeHistory(incoming, rows), limit);
}

/** 老于多少天算「旧记录」（列表里淡化显示，并提示文件可能已被移走） */
export function isOlderThan(entry: ExportHistoryEntry, days: number, now = Date.now()): boolean {
  return now - entry.ts > days * 24 * 60 * 60 * 1000;
}

// ——— kv 读写 ———

export async function readHistory(): Promise<ExportHistoryEntry[]> {
  try {
    const rows = await KvRepository.get<unknown[]>(HISTORY_KEY);
    if (!Array.isArray(rows)) return [];
    return trimHistory(
      rows.map(normalizeEntry).filter((row): row is ExportHistoryEntry => row !== null),
    );
  } catch {
    return [];
  }
}

export async function appendHistory(
  entry: Omit<ExportHistoryEntry, 'ts'> & { ts?: number },
): Promise<ExportHistoryEntry[]> {
  const rows = await readHistory();
  const incoming: ExportHistoryEntry = {
    ...entry,
    ts: entry.ts ?? Date.now(),
  };
  const next = pushHistory(rows, incoming);
  await KvRepository.set(HISTORY_KEY, next);
  return next;
}

export async function clearHistory(): Promise<ExportHistoryEntry[]> {
  await KvRepository.set(HISTORY_KEY, []);
  return [];
}

/** 删掉一条（用户手动清了某条怪记录） */
export async function removeHistoryAt(ts: number, fileName: string): Promise<ExportHistoryEntry[]> {
  const rows = await readHistory();
  const next = rows.filter((row) => !(row.ts === ts && row.fileName === fileName));
  await KvRepository.set(HISTORY_KEY, next);
  return next;
}
