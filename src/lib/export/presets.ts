// src/lib/export/presets.ts
// 0.5.6：导出预设——把一整套排版选项存成方案，下次一键套用。
// 存在 kv 里（`ps:export-presets`），不跟项目绑定，换项目也能用。
//
// 0.9.0 重做：
// - 内置三条（画册 / 参赛投稿 / 快速查看），新用户不用先存一个方案才能用；
// - 用户方案可改名、置顶、删除；置顶的排在最前；
// - 方案只记「怎么排」，不记「给谁排」：书名、卷首语、后记、排版台画布都属于某个项目，
//   套用时不跟着走，否则换个项目一导，封面还是上一本书的卷首语。

'use client';

import { DEFAULT_EXPORT_SETTINGS } from '@/config/app';
import { KvRepository } from '@/lib/db';
import { getTemplate, resolveBlocks } from '@/lib/export/blocks';
import type { ExportSettings } from '@/types/domain';

const PRESET_KEY = 'ps:export-presets';

/** 用户方案上限：再多就成列表地狱了 */
export const MAX_USER_PRESETS = 12;

export interface ExportPreset {
  id: string;
  name: string;
  settings: ExportSettings;
  savedAt: number;
  /** 置顶（内置方案不能置顶） */
  pinned?: boolean;
  /** 一句话说明这方案适合什么 */
  hint?: string;
  builtin?: boolean;
}

/** 属于「这本书」而不属于「这套排版」的字段 */
const PROJECT_OWNED: (keyof ExportSettings)[] = [
  'coverPhotoId',
  'grid',
  'useGrid',
  'useCanvas',
  'prefaceTitle',
  'preface',
  'afterword',
  'templateId',
];

/** 存方案前剥掉项目专属字段 —— 方案要能跨项目用 */
export function presetLayoutOnly(settings: ExportSettings): ExportSettings {
  const next = { ...settings };
  for (const key of PROJECT_OWNED) delete next[key];
  return next;
}

/**
 * 套用方案：以 base（当前项目设置）为底，覆盖方案里的排版项，
 * 项目专属字段一律保留 base 的。输出目录与「导出哪些照片」不在 ExportSettings 里，
 * 天然不会被覆盖。
 */
export function applyPreset(base: ExportSettings, preset: ExportPreset): ExportSettings {
  const merged: ExportSettings = { ...base, ...preset.settings };
  for (const key of PROJECT_OWNED) {
    const value = base[key];
    if (value !== undefined) {
      // 类型上逐个键赋值更安全，但键是联合类型，这里用一次断言最省事
      (merged as unknown as Record<string, unknown>)[key as string] = value;
    }
  }
  // 板块顺序与「按板块导出」的旧开关要一致，否则 docx 会按 legacy 字段重排
  merged.blocks = resolveBlocks(merged);
  return merged;
}

/** 内置方案：一整套覆盖（不是补丁），点了就知道会长什么样 */
interface BuiltinPreset {
  id: string;
  name: string;
  hint: string;
  patch: Partial<ExportSettings>;
}

const BUILTIN_DEFS: BuiltinPreset[] = [
  {
    id: 'builtin-photobook',
    name: '画册',
    hint: 'A4 单栏，一张照片一整页，只留图注与故事 —— 送人、印出来最像书',
    patch: {
      paperSize: 'a4',
      orientation: 'portrait',
      margins: 'normal',
      bodyColumns: 1,
      includeCover: true,
      includeOverview: true,
      pageBreakPerPhoto: true,
      layout: 'compact',
      captionStyle: 'title',
      captionUnderImage: true,
      includeScoreDetail: false,
      includeTechnique: true,
      includeTags: true,
      imageQuality: 'high',
      padSignature: true,
      blocks: getTemplate('photobook')?.blocks ?? DEFAULT_EXPORT_SETTINGS.blocks,
    },
  },
  {
    id: 'builtin-contest',
    name: '参赛投稿',
    hint: '图 + 自述 + 类别 + 评分 + 改进建议，一张一页，评委看得清',
    patch: {
      paperSize: 'a4',
      orientation: 'portrait',
      margins: 'normal',
      bodyColumns: 1,
      includeCover: true,
      includeOverview: true,
      pageBreakPerPhoto: true,
      layout: 'loose',
      captionStyle: 'both',
      captionUnderImage: true,
      includeScoreDetail: true,
      includeTechnique: true,
      includeTags: false,
      imageQuality: 'ultra',
      padSignature: false,
      blocks: getTemplate('contest')?.blocks ?? DEFAULT_EXPORT_SETTINGS.blocks,
    },
  },
  {
    id: 'builtin-quick',
    name: '快速查看',
    hint: '只排标题与图，不分张、不体检 —— 发给朋友先看一眼，或者自己过一遍',
    patch: {
      paperSize: 'a4',
      orientation: 'portrait',
      margins: 'narrow',
      bodyColumns: 1,
      includeCover: false,
      includeOverview: false,
      pageBreakPerPhoto: false,
      layout: 'compact',
      captionStyle: 'title',
      captionUnderImage: true,
      includeScoreDetail: false,
      includeTechnique: false,
      includeTags: false,
      imageQuality: 'standard',
      padSignature: false,
      blocks: ['title', 'image', 'caption'],
    },
  },
];

/** 内置方案的完整设置（默认值 < 补丁） */
export function builtinSettings(presetId: string): ExportSettings | null {
  const def = BUILTIN_DEFS.find((row) => row.id === presetId);
  if (!def) return null;
  const merged: ExportSettings = { ...DEFAULT_EXPORT_SETTINGS, ...def.patch };
  merged.blocks = resolveBlocks(merged);
  return merged;
}

export const BUILTIN_PRESETS: ExportPreset[] = BUILTIN_DEFS.map((def, index) => ({
  id: def.id,
  name: def.name,
  hint: def.hint,
  settings: builtinSettings(def.id) as ExportSettings,
  // 内置方案按定义顺序排，savedAt 只用来跟用户方案排在一起时垫底
  savedAt: Number.MAX_SAFE_INTEGER - index,
  builtin: true,
}));

function makeId(): string {
  return 'preset-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
}

function sortPresets(rows: ExportPreset[]): ExportPreset[] {
  return [...rows].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    if (Boolean(a.builtin) !== Boolean(b.builtin) && !a.pinned && !b.pinned) {
      // 用户自己存的排在内置前面：手里那几套才是天天在用的
      return a.builtin ? 1 : -1;
    }
    return b.savedAt - a.savedAt;
  });
}

/** 只读用户方案（内置的另算，不会写进 kv） */
export async function listUserPresets(): Promise<ExportPreset[]> {
  try {
    const rows = await KvRepository.get<ExportPreset[]>(PRESET_KEY);
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((row) => row && typeof row.id === 'string' && typeof row.name === 'string' && row.settings)
      .map((row) => ({
        ...row,
        savedAt: typeof row.savedAt === 'number' ? row.savedAt : 0,
        settings: presetLayoutOnly(row.settings),
        hint: row.hint,
        pinned: row.pinned === true,
      }));
  } catch {
    return [];
  }
}

/** 列表顺序：置顶 → 用户方案（新到旧）→ 内置三条 */
export async function listPresets(): Promise<ExportPreset[]> {
  const user = await listUserPresets();
  return sortPresets([...user, ...BUILTIN_PRESETS]);
}

/** 按 id 找一条（内置 + 用户都找） */
export async function findPreset(id: string): Promise<ExportPreset | null> {
  const rows = await listPresets();
  return rows.find((row) => row.id === id) ?? null;
}

async function writeUserPresets(rows: ExportPreset[]): Promise<ExportPreset[]> {
  await KvRepository.set(PRESET_KEY, rows);
  return rows;
}

/**
 * 存方案。同名覆盖（避免列表里一堆「A4 双栏」），
 * 不同名就插到最前；超过上限时丢掉最旧的一条（置顶的不丢）。
 */
export async function savePreset(
  name: string,
  settings: ExportSettings,
  hint?: string,
): Promise<ExportPreset[]> {
  const clean = (name ?? '').trim().slice(0, 24) || '未命名方案';
  const rows = await listUserPresets();
  const existing = rows.find((row) => row.name === clean);
  const entry: ExportPreset = {
    id: existing?.id ?? makeId(),
    name: clean,
    settings: presetLayoutOnly(settings),
    savedAt: Date.now(),
    // 新存的不置顶；覆盖同名方案时保留原来的置顶状态
    pinned: existing?.pinned === true,
    hint: hint ?? existing?.hint,
  };
  let next: ExportPreset[] = [entry, ...rows.filter((row) => row.id !== entry.id)];
  if (next.length > MAX_USER_PRESETS) {
    // 先丢最旧的非置顶方案；全部置顶了才丢最旧的一条
    const victim = [...next].reverse().find((row) => !row.pinned) ?? next[next.length - 1];
    next = next.filter((row) => row.id !== victim.id);
  }
  return writeUserPresets(next);
}

export async function removePreset(id: string): Promise<ExportPreset[]> {
  const rows = await listUserPresets();
  return writeUserPresets(rows.filter((row) => row.id !== id));
}

/** 改名：空名退回原名，撞名时拒绝（返回 null 让 UI 提示） */
export async function renamePreset(id: string, name: string): Promise<ExportPreset[] | null> {
  const clean = (name ?? '').trim().slice(0, 24);
  if (!clean) return null;
  const rows = await listUserPresets();
  if (rows.some((row) => row.name === clean && row.id !== id)) return null;
  return writeUserPresets(
    rows.map((row) => (row.id === id ? { ...row, name: clean } : row)),
  );
}

export async function togglePinPreset(id: string): Promise<ExportPreset[]> {
  const rows = await listUserPresets();
  return writeUserPresets(rows.map((row) => (row.id === id ? { ...row, pinned: !row.pinned } : row)));
}
