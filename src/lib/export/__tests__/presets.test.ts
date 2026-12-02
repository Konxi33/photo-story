// src/lib/export/__tests__/presets.test.ts
// 0.9.0：导出方案。内置三条 + 用户自存，存 kv `ps:export-presets`。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();

vi.mock('@/lib/db', () => ({
  KvRepository: {
    get: vi.fn(async (key: string) => (store.has(key) ? store.get(key) : null)),
    set: vi.fn(async (key: string, value: unknown) => {
      store.set(key, value);
    }),
  },
}));

import { DEFAULT_EXPORT_SETTINGS } from '@/config/app';
import {
  BUILTIN_PRESETS,
  MAX_USER_PRESETS,
  applyPreset,
  builtinSettings,
  listPresets,
  listUserPresets,
  presetLayoutOnly,
  removePreset,
  renamePreset,
  savePreset,
  togglePinPreset,
  type ExportPreset,
} from '@/lib/export/presets';
import type { ExportSettings } from '@/types/domain';

/** 当前项目的设置：带封面照片、排版台画布、卷首语 —— 套方案时一项都不能被冲掉 */
const projectSettings = (): ExportSettings => ({
  ...DEFAULT_EXPORT_SETTINGS,
  coverPhotoId: 'photo-cover',
  grid: { items: [{ id: 'image', col: 1, row: 1, w: 6, h: 12 }] } as never,
  useCanvas: true,
  useGrid: true,
  prefaceTitle: '写在前面',
  preface: '这是这本书的卷首语。',
  afterword: '后记。',
  templateId: 'contest',
});

const savedSettings = (patch: Partial<ExportSettings> = {}): ExportSettings => ({
  ...DEFAULT_EXPORT_SETTINGS,
  paperSize: 'a5',
  bodyColumns: 2,
  ...patch,
});

describe('内置方案', () => {
  it('三条内置：画册 / 参赛投稿 / 快速查看', () => {
    expect(BUILTIN_PRESETS.map((row) => row.name)).toEqual(['画册', '参赛投稿', '快速查看']);
    expect(BUILTIN_PRESETS.every((row) => row.builtin)).toBe(true);
  });

  it('内置方案是一整套覆盖，不是半套补丁', () => {
    const quick = builtinSettings('builtin-quick');
    expect(quick?.includeOverview).toBe(false);
    expect(quick?.pageBreakPerPhoto).toBe(false);
    expect(quick?.imageQuality).toBe('standard');
    expect(quick?.blocks).toEqual(['title', 'image', 'caption']);
    const contest = builtinSettings('builtin-contest');
    expect(contest?.includeScoreDetail).toBe(true);
    expect(contest?.blocks).toContain('score');
    expect(builtinSettings('nope')).toBeNull();
  });
});

describe('applyPreset', () => {
  it('覆盖排版项，但不动封面照片、画布、卷首语这些「这本书」的东西', () => {
    const base = projectSettings();
    const next = applyPreset(base, BUILTIN_PRESETS[2]);
    expect(next.paperSize).toBe('a4'); // 方案里的
    expect(next.includeOverview).toBe(false);
    // 项目专属原样保留
    expect(next.coverPhotoId).toBe('photo-cover');
    expect(next.grid).toBe(base.grid);
    expect(next.useCanvas).toBe(true);
    expect(next.preface).toBe('这是这本书的卷首语。');
    expect(next.prefaceTitle).toBe('写在前面');
    expect(next.afterword).toBe('后记。');
  });

  it('套完板块顺序与 blocks 一致（不会退回旧布尔开关的重排）', () => {
    const next = applyPreset(projectSettings(), BUILTIN_PRESETS[0]);
    expect(next.blocks).toEqual(BUILTIN_PRESETS[0].settings.blocks);
  });

  it('不修改传进来的 base', () => {
    const base = projectSettings();
    const snapshot = JSON.stringify(base);
    applyPreset(base, BUILTIN_PRESETS[1]);
    expect(JSON.stringify(base)).toBe(snapshot);
  });

  it('项目专属字段在存储里就被剥掉', () => {
    const stripped = presetLayoutOnly(projectSettings());
    expect(stripped.coverPhotoId).toBeUndefined();
    expect(stripped.grid).toBeUndefined();
    expect(stripped.preface).toBeUndefined();
    expect(stripped.afterword).toBeUndefined();
    expect(stripped.templateId).toBeUndefined();
    expect(stripped.paperSize).toBe('a4');
  });
});

describe('用户方案读写', () => {
  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
  });

  it('存一条，能读回来，且带置顶', async () => {
    const rows = await savePreset('我的 A5 双栏', savedSettings());
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('我的 A5 双栏');
    expect(rows[0].pinned).toBe(false);
    const readBack = await listUserPresets();
    expect(readBack[0].settings.paperSize).toBe('a5');
    expect(store.has('ps:export-presets')).toBe(true);
  });

  it('同名覆盖，不堆一堆「A5 双栏」', async () => {
    await savePreset('A5 双栏', savedSettings());
    const rows = await savePreset('A5 双栏', savedSettings({ imageQuality: 'ultra' }));
    expect(rows).toHaveLength(1);
    expect(rows[0].settings.imageQuality).toBe('ultra');
  });

  it('空名字落成「未命名方案」，超长名字截到 24 字', async () => {
    const blank = await savePreset('   ', savedSettings());
    expect(blank[0].name).toBe('未命名方案');
    const long = await savePreset('很'.repeat(40), savedSettings());
    expect(long.find((row) => row.name === '很'.repeat(24))).toBeTruthy();
  });

  it(`最多 ${MAX_USER_PRESETS} 条，挤掉最旧的非置顶那条`, async () => {
    for (let i = 0; i < MAX_USER_PRESETS + 2; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await savePreset('方案' + i, savedSettings());
    }
    const rows = await listUserPresets();
    expect(rows).toHaveLength(MAX_USER_PRESETS);
    expect(rows.some((row) => row.name === '方案0')).toBe(false);
    expect(rows.some((row) => row.name === `方案${MAX_USER_PRESETS + 1}`)).toBe(true);
  });

  it('改名：撞名拒绝，空名拒绝', async () => {
    const [first] = await savePreset('甲', savedSettings());
    await savePreset('乙', savedSettings());
    expect(await renamePreset(first.id, '乙')).toBeNull();
    expect(await renamePreset(first.id, '   ')).toBeNull();
    const renamed = await renamePreset(first.id, '甲改');
    expect(renamed?.find((row) => row.id === first.id)?.name).toBe('甲改');
  });

  it('置顶会排到用户方案最前（并且列表里出现在内置之前）', async () => {
    const [a] = await savePreset('老方案', savedSettings());
    await new Promise((resolve) => setTimeout(resolve, 2));
    await savePreset('新方案', savedSettings());
    await togglePinPreset(a.id);
    const all = await listPresets();
    expect(all[0].id).toBe(a.id);
    expect(all.filter((row) => row.builtin)).toHaveLength(3);
  });

  it('删除只删那一条', async () => {
    const [a] = await savePreset('删我', savedSettings());
    await savePreset('留我', savedSettings());
    const rows = await removePreset(a.id);
    expect(rows.map((row) => row.name)).toEqual(['留我']);
  });

  it('用户方案排在三个内置之前，内置顺序固定', async () => {
    await savePreset('常用', savedSettings());
    const all = await listPresets();
    expect(all[0].name).toBe('常用');
    expect(all.slice(1).map((row) => row.name)).toEqual(['画册', '参赛投稿', '快速查看']);
  });

  it('kv 里的脏行不会让列表炸掉', async () => {
    store.set('ps:export-presets', [null, { name: '缺设置' }, { id: 'x', name: '好', settings: {}, savedAt: 1 }]);
    const rows = await listUserPresets();
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('好');
  });

  it('listPresets 永远给出内置三条，哪怕 kv 是空的', async () => {
    const all: ExportPreset[] = await listPresets();
    expect(all.filter((row) => row.builtin)).toHaveLength(3);
  });
});
