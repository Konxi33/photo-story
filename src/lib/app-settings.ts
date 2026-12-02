// src/lib/app-settings.ts
// 应用设置（kv: app:settings）的读-改-写合并。
//
// 设置页、AI 设置弹窗等只编辑其中一部分字段；如果直接构造一个 AppSettings
// 整条写回，表单里没有的字段（导出目录、侧栏折叠、画廊排序等）会被悄悄清掉。
// 所有「保存一部分设置」的地方都应该走这里。

import { DEFAULT_APP_SETTINGS, STORAGE_KEY_APP_SETTINGS } from '@/config/app';
import { KvRepository } from '@/lib/db';
import type { AppSettings } from '@/types/domain';

/** 合并：默认值 < 已存设置 < 本次修改。已存但默认值里没有的字段同样保留。 */
export function mergeAppSettings(
  saved: Partial<AppSettings> | null | undefined,
  patch: Partial<AppSettings>,
): AppSettings {
  return {
    ...DEFAULT_APP_SETTINGS,
    ...(saved ?? {}),
    ...patch,
  } as AppSettings;
}

/**
 * 保存一部分设置：先读回整条，再合并写回。
 * 返回真正落盘的完整设置（调用方要派发事件时用）。
 */
export async function saveAppSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const saved = await KvRepository.get<AppSettings>(STORAGE_KEY_APP_SETTINGS);
  const next = mergeAppSettings(saved, patch);
  await KvRepository.set(STORAGE_KEY_APP_SETTINGS, next);
  return next;
}
