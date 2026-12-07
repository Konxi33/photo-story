// src/lib/appearance.ts
// 外观（主题 / 玻璃 / 字体）的唯一写入点：
// 同时更新 <html> 上的标记、CSS 变量与 localStorage，保证首帧不闪。

import type { BackgroundTheme, FontFamily, ThemeMode } from '@/types/domain';

export interface Appearance {
  /** 旧字段，保留用于兼容；实际以 themeMode 为准 */
  darkMode: boolean;
  themeMode: ThemeMode;
  glass: boolean;
  glassBlur: number;
  fontFamily: FontFamily;
  /**
   * 1.0.0.1：背景色调。之前设置页里那四个色块（纸白 / 暖黄 / 冷灰 / 暗色）
   * 只写进 kv，没有任何 CSS 消费 —— 点了没反应，是「半成品开关」里最刺眼的一个。
   * 现在它落到 <html data-bg>，由 globals.css 覆盖 --color-paper / --color-surface
   * 与两团背景柔光的颜色。
   */
  background: BackgroundTheme;
}

export const DEFAULT_APPEARANCE: Appearance = {
  darkMode: false,
  themeMode: 'system',
  glass: false,
  glassBlur: 24,
  fontFamily: 'round',
  background: 'paper',
};

/** 只有这几个值会落到 data-bg 上；写错就退回纸白 */
export function normalizeBackground(value: unknown): BackgroundTheme {
  return value === 'warm' || value === 'cool' || value === 'dark' ? value : 'paper';
}

const STORAGE_KEY = 'ps:appearance';

/**
 * 0.7.3：把外观也镜像到 cookie，供服务端首帧直接渲染到 <html> 上。
 *
 * 为什么非做不可：主题原本只存在 localStorage，服务端拿不到，只能靠 <head> 里的
 * 内联脚本在水合前改 <html> 的 data-* 属性。React 19 会在根元素上比对属性，
 * 脚本一改就判定「服务端渲染的 HTML 和客户端不一致」（React #418），整棵树重画一遍。
 * cookie 让服务端把同一份值直接渲染出来，内联脚本只在值确实不同的时候才动手，
 * 正常打开时一个属性都不碰。
 */
export const UI_COOKIE = 'ps_ui';
export const SIDEBAR_COOKIE = 'ps_side';

type CookieWriter = (name: string, value: string) => void;

const writeCookie: CookieWriter = (name, value) => {
  try {
    document.cookie = `${name}=${value}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    // cookie 写不了就只退化成本地 localStorage
  }
};

/** 侧栏折叠状态也镜像一份，避免首帧脚本改 data-sidebar 触发同样的水合问题 */
export function mirrorSidebarCookie(compact: boolean): void {
  if (typeof document === 'undefined') return;
  writeCookie(SIDEBAR_COOKIE, compact ? 'compact' : 'expanded');
}

export function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** 根据主题模式解析出最终是否深色 */
export function resolveDark(mode: ThemeMode, fallback: boolean): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  // 跟随系统：只听系统的。
  // 0.7.1 修：原来写的是 `systemPrefersDark() || fallback`，而 fallback 是「上次解析出来的深色值」
  // （applyAppearance 会把解析结果写回 darkMode）。于是只要深色过一次，切回「跟随系统」
  // 在浅色系统上也永远是深色 —— 用户看到的就是「跟随系统那档根本没反应」。
  // fallback 只在拿不到 matchMedia 时才用作兜底。
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return systemPrefersDark();
  }
  return fallback;
}

export function readStoredAppearance(): Appearance {
  if (typeof window === 'undefined') return DEFAULT_APPEARANCE;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    const parsed = JSON.parse(raw) as Partial<Appearance>;
    return { ...DEFAULT_APPEARANCE, ...parsed };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

/** 应用外观到 DOM（可在任意时刻调用，立即生效） */
export function applyAppearance(appearance: Appearance): void {
  if (typeof document === 'undefined') return;

  const dark = resolveDark(appearance.themeMode, appearance.darkMode);
  const root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.themeMode = appearance.themeMode;
  root.dataset.glass = appearance.glass ? 'on' : 'off';
  root.dataset.font = appearance.fontFamily;
  // 1.0.0.1：背景色调。深色模式下「暗色」以外的选择没有意义（纸面已经是黑的），
  // 所以 data-bg 照写，CSS 里深色规则优先级更高，不会把深色底刷成暖黄。
  root.dataset.bg = normalizeBackground(appearance.background);
  root.style.setProperty('--glass-blur', `${appearance.glassBlur}px`);
  root.style.colorScheme = dark ? 'dark' : 'light';

  // 让 Electron 的原生标题栏也跟着变（Windows 11 会跟随 dark 主题）
  const api = typeof window !== 'undefined' ? window.photoStory : undefined;
  if (api?.setThemeSource) {
    void api.setThemeSource(appearance.themeMode).catch(() => undefined);
  }

  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...appearance, darkMode: dark }),
    );
  } catch {
    // 隐私模式写不了就算了
  }

  // 同步镜像到 cookie：dark|themeMode|glass|font|blur|bg
  writeCookie(
    UI_COOKIE,
    [
      dark ? 'dark' : 'light',
      appearance.themeMode,
      appearance.glass ? 'on' : 'off',
      appearance.fontFamily,
      String(Math.round(appearance.glassBlur)),
      normalizeBackground(appearance.background),
    ].join('|'),
  );
}
