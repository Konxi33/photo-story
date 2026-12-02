// src/lib/ai/analyze-style.ts
// 单张生成入口（工作台「重新识别」、编辑面板「重新生成 / 按描述生成」）读一次全局写法设置。
//
// 为什么需要这个：批量生成走 runBatchAnalysis，一直带着 titleStyle / titleRange /
// narrativeStyle / storyLength；但上面那三个单张入口以前什么都不传，服务端于是用
// 提示词里的默认口径（写死的字数、默认命名法），本地收尾也回落到 1–14 字。
// 用户改「标题字数 6–8」「故事长度 短」，在单张入口点一次就完全没反应 ——
// 这就是「字数限制 / 故事长度限制没用」和「标题还是老样子」的来源。
//
// 这里只做一件事：把设置读出来，规整成 AnalyzeStyleOptions，读不到就返回 undefined（用默认）。

import { STORAGE_KEY_APP_SETTINGS } from '@/config/app';
import { clampTitleRange, normalizeTitleStyle } from '@/config/styles';
import { KvRepository } from '@/lib/db';
import type { AnalyzeStyleOptions, AppSettings } from '@/types/domain';

export async function loadAnalyzeStyle(existingTitles?: string[]): Promise<AnalyzeStyleOptions | undefined> {
  const titles = (existingTitles ?? []).map((t) => t.trim()).filter(Boolean);

  try {
    const saved = await KvRepository.get<AppSettings>(STORAGE_KEY_APP_SETTINGS);
    if (!saved) return titles.length > 0 ? { existingTitles: titles } : undefined;
    return {
      // 老项目里存的是 'literary' / 'plain' 这类旧 id，读出来先归一到五种写法上
      titleStyle: normalizeTitleStyle(saved.titleStyle),
      titleRange: clampTitleRange(saved.titleRange),
      narrativeStyle: saved.narrativeStyle ?? 'essay',
      storyLength: saved.storyLength ?? 'medium',
      ...(titles.length > 0 ? { existingTitles: titles } : {}),
    };
  } catch {
    // 设置读不到不算错：用提示词默认口径生成，总比直接报错好
    return titles.length > 0 ? { existingTitles: titles } : undefined;
  }
}
