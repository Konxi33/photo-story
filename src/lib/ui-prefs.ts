import type {
  AppSettings,
  CornerStyle,
  PhotoClickAction,
  RailScrollbar,
  RailWidth,
  UiDensity,
} from '@/types/domain';

/**
 * 0.9.2 界面偏好
 * ---------------------------------------------------------------------------
 * 需求来源：用户说「设置里的可调项还是少了，感觉没给用户自己选择的权力」。
 * 这一批全是**界面手感**上的选择：密度、圆角、侧栏宽度、滚动条、悬停抬升、
 * 顶栏自动隐藏、照片墙悬停放大、单击行为。
 *
 * 分工：
 *   - 这里只管「偏好 → `<html>` 上的 data-* 属性」，落盘走 localStorage + cookie；
 *   - 真正长得不一样靠 globals.css 里的 `html[data-*]` 规则，以及少数 JS 在动手前
 *     问一句 `hoverLiftEnabled()` / `wallHoverZoom()` / `photoClickAction()`；
 *   - 设置页调 `applyUiPrefs(prefs, false)` 做实时预览，用户没保存就离开时，
 *     下次启动仍按老偏好走（跟 motion-prefs.ts 同一套约定）。
 *
 * 属性约定（globals.css / app-shell 按这个接线）：
 *   html[data-density='relaxed'|'normal'|'compact']   行高、卡片内边距
 *   html[data-corner='soft'|'normal'|'sharp']         圆角刻度（--radius*）
 *   html[data-rail-width='narrow'|'normal'|'wide']    侧栏宽度（--rail-w）
 *   html[data-rail-scrollbar='auto'|'always']         侧栏滚动条是否常显
 *   html[data-hover-lift='on'|'off']                  卡片悬停抬升
 *   html[data-auto-hide-header='on'|'off']            滚动时隐藏顶栏
 *   html[data-wall-hover-zoom='on'|'off']             照片墙悬停放大
 *   html[data-photo-click='edit'|'select']            照片库单击行为
 */

export interface UiPrefs {
  uiDensity: UiDensity;
  hoverLift: boolean;
  railScrollbar: RailScrollbar;
  railWidth: RailWidth;
  autoHideHeader: boolean;
  cornerStyle: CornerStyle;
  wallHoverZoom: boolean;
  photoClickAction: PhotoClickAction;
}

export const UI_PREFS_STORAGE_KEY = 'ps:ui-prefs';
/** 首帧用的 cookie（服务端直接画成 data-*，避免先按默认值闪一下再变） */
export const UI_PREFS_COOKIE = 'ps_uip';

export const DEFAULT_UI_PREFS: UiPrefs = {
  uiDensity: 'normal',
  hoverLift: true,
  railScrollbar: 'auto',
  railWidth: 'normal',
  autoHideHeader: false,
  cornerStyle: 'normal',
  wallHoverZoom: true,
  photoClickAction: 'edit',
};

const DENSITIES: UiDensity[] = ['relaxed', 'normal', 'compact'];
const RAIL_SCROLLBARS: RailScrollbar[] = ['auto', 'always'];
const RAIL_WIDTHS: RailWidth[] = ['narrow', 'normal', 'wide'];
const CORNERS: CornerStyle[] = ['soft', 'normal', 'sharp'];
const CLICK_ACTIONS: PhotoClickAction[] = ['edit', 'select'];

function pick<T extends string>(options: readonly T[], value: unknown, fallback: T): T {
  return typeof value === 'string' && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}

function pickBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** 把 AppSettings（可能缺字段的老数据）归一成完整的界面偏好 */
export function normalizeUiPrefs(input: unknown): UiPrefs {
  const raw = (input ?? {}) as Partial<AppSettings>;
  return {
    uiDensity: pick(DENSITIES, raw.uiDensity, DEFAULT_UI_PREFS.uiDensity),
    hoverLift: pickBool(raw.hoverLift, DEFAULT_UI_PREFS.hoverLift),
    railScrollbar: pick(RAIL_SCROLLBARS, raw.railScrollbar, DEFAULT_UI_PREFS.railScrollbar),
    railWidth: pick(RAIL_WIDTHS, raw.railWidth, DEFAULT_UI_PREFS.railWidth),
    autoHideHeader: pickBool(raw.autoHideHeader, DEFAULT_UI_PREFS.autoHideHeader),
    cornerStyle: pick(CORNERS, raw.cornerStyle, DEFAULT_UI_PREFS.cornerStyle),
    wallHoverZoom: pickBool(raw.wallHoverZoom, DEFAULT_UI_PREFS.wallHoverZoom),
    photoClickAction: pick(CLICK_ACTIONS, raw.photoClickAction, DEFAULT_UI_PREFS.photoClickAction),
  };
}

/** AppSettings → 界面偏好（设置页读设置时用） */
export function uiPrefsFromSettings(settings: Partial<AppSettings> | null | undefined): UiPrefs {
  return normalizeUiPrefs(settings);
}

/** 界面偏好 → 可以合并回 AppSettings 的那几个字段 */
export function uiPrefsToSettings(prefs: UiPrefs): Required<UiPrefs> {
  return { ...prefs };
}

/** cookie 形如 `normal|1|auto|normal|0|normal|1|edit` */
export function readUiPrefsCookie(value: string | undefined | null): UiPrefs {
  if (!value) return DEFAULT_UI_PREFS;
  const parts = value.split('|');
  return normalizeUiPrefs({
    uiDensity: parts[0],
    hoverLift: parts[1] === undefined ? undefined : parts[1] === '1',
    railScrollbar: parts[2],
    railWidth: parts[3],
    autoHideHeader: parts[4] === undefined ? undefined : parts[4] === '1',
    cornerStyle: parts[5],
    wallHoverZoom: parts[6] === undefined ? undefined : parts[6] === '1',
    photoClickAction: parts[7],
  });
}

function encodeCookieValue(prefs: UiPrefs): string {
  return [
    prefs.uiDensity,
    prefs.hoverLift ? '1' : '0',
    prefs.railScrollbar,
    prefs.railWidth,
    prefs.autoHideHeader ? '1' : '0',
    prefs.cornerStyle,
    prefs.wallHoverZoom ? '1' : '0',
    prefs.photoClickAction,
  ].join('|');
}

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match?.[1];
}

function writeCookie(prefs: UiPrefs): void {
  if (typeof document === 'undefined') return;
  const maxAge = 60 * 60 * 24 * 365;
  document.cookie = `${UI_PREFS_COOKIE}=${encodeCookieValue(prefs)}; path=/; max-age=${maxAge}; samesite=lax`;
}

/** 读已保存的界面偏好；localStorage 优先，没有就退回 cookie，都没有就用默认 */
export function readStoredUiPrefs(): UiPrefs {
  if (typeof window === 'undefined') return DEFAULT_UI_PREFS;
  try {
    const raw = window.localStorage.getItem(UI_PREFS_STORAGE_KEY);
    if (!raw) return readUiPrefsCookie(readCookie(UI_PREFS_COOKIE));
    return normalizeUiPrefs(JSON.parse(raw));
  } catch {
    return DEFAULT_UI_PREFS;
  }
}

/**
 * 把界面偏好写到 <html> 上。
 * `persist = false` 用于设置页的实时预览——只改当前这一屏，不落盘。
 */
export function applyUiPrefs(prefs: UiPrefs, persist = true): UiPrefs {
  const next = normalizeUiPrefs(prefs);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.density = next.uiDensity;
    root.dataset.corner = next.cornerStyle;
    root.dataset.railWidth = next.railWidth;
    root.dataset.railScrollbar = next.railScrollbar;
    root.dataset.hoverLift = next.hoverLift ? 'on' : 'off';
    root.dataset.autoHideHeader = next.autoHideHeader ? 'on' : 'off';
    root.dataset.wallHoverZoom = next.wallHoverZoom ? 'on' : 'off';
    root.dataset.photoClick = next.photoClickAction;
    if (!persist) return next;
    try {
      window.localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* 隐私模式下写不进去就算了 */
    }
    writeCookie(next);
  }
  return next;
}

/** 卡片 / 列表要不要悬停抬升（JS 驱动的抬升在动手前问一句） */
export function hoverLiftEnabled(): boolean {
  if (typeof document === 'undefined') return true;
  return document.documentElement.dataset.hoverLift !== 'off';
}

/** 照片墙的磁贴要不要悬停放大 */
export function wallHoverZoom(): boolean {
  if (typeof document === 'undefined') return true;
  return document.documentElement.dataset.wallHoverZoom !== 'off';
}

/** 照片库单击：进编辑还是只选中 */
export function photoClickAction(): PhotoClickAction {
  if (typeof document === 'undefined') return 'edit';
  return document.documentElement.dataset.photoClick === 'select' ? 'select' : 'edit';
}

/** 当前界面密度（列表行高、卡片内边距按它算） */
export function uiDensity(): UiDensity {
  if (typeof document === 'undefined') return 'normal';
  return pick(DENSITIES, document.documentElement.dataset.density, 'normal');
}

/** 侧栏滚动条要不要一直显示 */
export function railScrollbarAlways(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.dataset.railScrollbar === 'always';
}
