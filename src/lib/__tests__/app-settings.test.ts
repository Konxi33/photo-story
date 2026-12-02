// src/lib/__tests__/app-settings.test.ts
// 回归：只保存「AI 设置」里的几个字段时，不能把其它设置一起清掉。
// 以前 SettingsDialog 构造一个只含 5 个字段的 AppSettings 整条 set()，
// 导出目录、侧栏折叠、画廊排序、存储提示条全部被重置。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const kvGet = vi.fn();
const kvSet = vi.fn();

vi.mock('@/lib/db', () => ({
  KvRepository: {
    get: (...args: unknown[]) => kvGet(...args),
    set: (...args: unknown[]) => kvSet(...args),
  },
}));

import { DEFAULT_APP_SETTINGS, STORAGE_KEY_APP_SETTINGS } from '@/config/app';
import { mergeAppSettings, saveAppSettings } from '@/lib/app-settings';
import type { AppSettings } from '@/types/domain';

const saved: Partial<AppSettings> = {
  exportDir: 'D:\\照片导出',
  sidebarCollapsed: true,
  gallerySortDir: 'desc',
  galleryColumns: 5,
  defaultLayoutPreset: 'journal',
  scoreEngine: 'local',
  storageNoticeDismissed: true,
  compressOnUpload: false,
  keepOriginal: false,
  previewMaxEdge: 480,
};

beforeEach(() => {
  kvGet.mockReset();
  kvSet.mockReset();
});

describe('mergeAppSettings', () => {
  it('本次修改之外已存的字段全部保留', () => {
    const next = mergeAppSettings(saved, { concurrency: 8 });
    expect(next.concurrency).toBe(8);
    expect(next.exportDir).toBe('D:\\照片导出');
    expect(next.sidebarCollapsed).toBe(true);
    expect(next.gallerySortDir).toBe('desc');
    expect(next.galleryColumns).toBe(5);
    expect(next.defaultLayoutPreset).toBe('journal');
    expect(next.scoreEngine).toBe('local');
    expect(next.storageNoticeDismissed).toBe(true);
    expect(next.compressOnUpload).toBe(false);
    expect(next.keepOriginal).toBe(false);
    expect(next.previewMaxEdge).toBe(480);
  });

  it('没存过时用默认值补齐，缺字段不出现 undefined', () => {
    const next = mergeAppSettings(undefined, { maxRetries: 2 });
    expect(next.maxRetries).toBe(2);
    expect(next).toMatchObject(DEFAULT_APP_SETTINGS);
    expect(next.previewMaxEdge).toBe(DEFAULT_APP_SETTINGS.previewMaxEdge);
    expect(Object.values(next).every((value) => value !== undefined)).toBe(true);
  });

  it('空对象与 null 不会把默认值写成 undefined', () => {
    for (const empty of [{}, null, undefined]) {
      const next = mergeAppSettings(empty, {});
      expect(next.concurrency).toBe(DEFAULT_APP_SETTINGS.concurrency);
    }
  });
});

describe('saveAppSettings（读-改-写）', () => {
  it('保存生成参数后导出目录等其它设置仍在', async () => {
    kvGet.mockResolvedValue(saved);
    kvSet.mockResolvedValue(undefined);

    const next = await saveAppSettings({ concurrency: 3, timeoutMs: 60_000, maxRetries: 1 });

    expect(kvGet).toHaveBeenCalledWith(STORAGE_KEY_APP_SETTINGS);
    expect(kvSet).toHaveBeenCalledTimes(1);
    const [key, written] = kvSet.mock.calls[0] as [string, AppSettings];
    expect(key).toBe(STORAGE_KEY_APP_SETTINGS);
    // 写回去的是合并结果：新字段生效，旧字段一个不少
    expect(written).toMatchObject({
      concurrency: 3,
      timeoutMs: 60_000,
      maxRetries: 1,
      exportDir: 'D:\\照片导出',
      sidebarCollapsed: true,
      gallerySortDir: 'desc',
      storageNoticeDismissed: true,
      scoreEngine: 'local',
    });
    expect(next).toEqual(written);
  });

  it('KV 里还没有设置时也能写出一条完整默认设置', async () => {
    kvGet.mockResolvedValue(undefined);
    kvSet.mockResolvedValue(undefined);

    const next = await saveAppSettings({ concurrency: 2 });

    expect(kvSet).toHaveBeenCalledTimes(1);
    expect(next.concurrency).toBe(2);
    expect(next.timeoutMs).toBe(DEFAULT_APP_SETTINGS.timeoutMs);
    // 默认值里没有的字段保持「没写过」而不是 undefined 覆盖
    expect('galleryColumns' in next ? next.galleryColumns : undefined).toBeUndefined();
  });
});
