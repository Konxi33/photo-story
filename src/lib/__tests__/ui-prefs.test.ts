// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/"}

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_UI_PREFS,
  UI_PREFS_COOKIE,
  UI_PREFS_STORAGE_KEY,
  applyUiPrefs,
  hoverLiftEnabled,
  normalizeUiPrefs,
  photoClickAction,
  railScrollbarAlways,
  readStoredUiPrefs,
  readUiPrefsCookie,
  uiDensity,
  uiPrefsFromSettings,
  uiPrefsToSettings,
  wallHoverZoom,
} from '@/lib/ui-prefs';

const memory = new Map<string, string>();

beforeAll(() => {
  if (!window.localStorage) {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => memory.get(key) ?? null,
        setItem: (key: string, value: string) => void memory.set(key, String(value)),
        removeItem: (key: string) => void memory.delete(key),
        clear: () => memory.clear(),
        key: (index: number) => Array.from(memory.keys())[index] ?? null,
        get length() {
          return memory.size;
        },
      },
    });
  }
});

beforeEach(() => {
  memory.clear();
  window.localStorage.clear();
  // 清掉上一个用例写的 cookie
  document.cookie = `${UI_PREFS_COOKIE}=; path=/; max-age=0`;
  const root = document.documentElement;
  root.removeAttribute('style');
  for (const attr of [
    'data-density',
    'data-corner',
    'data-rail-width',
    'data-rail-scrollbar',
    'data-hover-lift',
    'data-auto-hide-header',
    'data-wall-hover-zoom',
    'data-photo-click',
  ]) {
    root.removeAttribute(attr);
  }
});

describe('normalizeUiPrefs', () => {
  it('空数据回落到默认值', () => {
    expect(normalizeUiPrefs(undefined)).toEqual(DEFAULT_UI_PREFS);
    expect(normalizeUiPrefs(null)).toEqual(DEFAULT_UI_PREFS);
    expect(normalizeUiPrefs({})).toEqual(DEFAULT_UI_PREFS);
  });

  it('老用户数据里只有部分字段时，缺的用默认值补齐', () => {
    const prefs = normalizeUiPrefs({ uiDensity: 'compact' });
    expect(prefs.uiDensity).toBe('compact');
    expect(prefs.railWidth).toBe(DEFAULT_UI_PREFS.railWidth);
    expect(prefs.hoverLift).toBe(DEFAULT_UI_PREFS.hoverLift);
  });

  it('非法取值一律回退到默认值，不会被写进 data-*', () => {
    const prefs = normalizeUiPrefs({
      uiDensity: 'tiny' as never,
      railScrollbar: 'sometimes' as never,
      railWidth: 'huge' as never,
      cornerStyle: 'round' as never,
      photoClickAction: 'preview' as never,
      hoverLift: 'yes' as never,
    });
    expect(prefs).toEqual(DEFAULT_UI_PREFS);
  });

  it('明确给了 false 的布尔项要保留 false，不能当成缺省', () => {
    const prefs = normalizeUiPrefs({ hoverLift: false, wallHoverZoom: false });
    expect(prefs.hoverLift).toBe(false);
    expect(prefs.wallHoverZoom).toBe(false);
  });
});

describe('applyUiPrefs', () => {
  it('把偏好写成 <html> 上的 data-* 属性', () => {
    applyUiPrefs({
      uiDensity: 'compact',
      hoverLift: false,
      railScrollbar: 'always',
      railWidth: 'wide',
      autoHideHeader: true,
      cornerStyle: 'sharp',
      wallHoverZoom: false,
      photoClickAction: 'select',
    });
    const root = document.documentElement;
    expect(root.dataset.density).toBe('compact');
    expect(root.dataset.corner).toBe('sharp');
    expect(root.dataset.railWidth).toBe('wide');
    expect(root.dataset.railScrollbar).toBe('always');
    expect(root.dataset.hoverLift).toBe('off');
    expect(root.dataset.autoHideHeader).toBe('on');
    expect(root.dataset.wallHoverZoom).toBe('off');
    expect(root.dataset.photoClick).toBe('select');
  });

  it('persist = false 只改这一屏，不写 localStorage 也不写 cookie', () => {
    applyUiPrefs({ ...DEFAULT_UI_PREFS, uiDensity: 'relaxed' }, false);
    expect(document.documentElement.dataset.density).toBe('relaxed');
    expect(window.localStorage.getItem(UI_PREFS_STORAGE_KEY)).toBeNull();
    expect(document.cookie).not.toContain(`${UI_PREFS_COOKIE}=`);
  });

  it('persist = true 时落盘，并写一份 cookie 给首帧用', () => {
    applyUiPrefs({
      uiDensity: 'compact',
      hoverLift: true,
      railScrollbar: 'always',
      railWidth: 'narrow',
      autoHideHeader: false,
      cornerStyle: 'soft',
      wallHoverZoom: true,
      photoClickAction: 'select',
    });
    const stored = window.localStorage.getItem(UI_PREFS_STORAGE_KEY);
    expect(stored).toBeTruthy();
    expect(JSON.parse(stored ?? '{}')).toMatchObject({ uiDensity: 'compact', cornerStyle: 'soft', railWidth: 'narrow' });
    expect(document.cookie).toContain(`${UI_PREFS_COOKIE}=compact|1|always|narrow|0|soft|1|select`);
  });

  it('applyUiPrefs 会把非法输入归一后再写属性', () => {
    applyUiPrefs({ ...DEFAULT_UI_PREFS, uiDensity: 'weird' as never });
    expect(document.documentElement.dataset.density).toBe('normal');
  });
});

describe('读回与 JS 查询函数', () => {
  it('readStoredUiPrefs 没有存过时退回 cookie，再退回默认值', () => {
    expect(readStoredUiPrefs()).toEqual(DEFAULT_UI_PREFS);
    document.cookie = `${UI_PREFS_COOKIE}=compact|0|always|wide|1|sharp|0|select; path=/`;
    expect(readStoredUiPrefs()).toEqual({
      uiDensity: 'compact',
      hoverLift: false,
      railScrollbar: 'always',
      railWidth: 'wide',
      autoHideHeader: true,
      cornerStyle: 'sharp',
      wallHoverZoom: false,
      photoClickAction: 'select',
    });
  });

  it('localStorage 优先于 cookie', () => {
    document.cookie = `${UI_PREFS_COOKIE}=compact|1|always|wide|1|sharp|1|select; path=/`;
    window.localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify({ ...DEFAULT_UI_PREFS, uiDensity: 'relaxed' }));
    expect(readStoredUiPrefs().uiDensity).toBe('relaxed');
  });

  it('存的 JSON 坏了也不炸，直接回落默认值', () => {
    window.localStorage.setItem(UI_PREFS_STORAGE_KEY, '{ not json');
    expect(readStoredUiPrefs()).toEqual(DEFAULT_UI_PREFS);
  });

  it('readUiPrefsCookie 容错：空串 / 段数不足都给默认值', () => {
    expect(readUiPrefsCookie(undefined)).toEqual(DEFAULT_UI_PREFS);
    expect(readUiPrefsCookie('')).toEqual(DEFAULT_UI_PREFS);
    expect(readUiPrefsCookie('compact')).toEqual({ ...DEFAULT_UI_PREFS, uiDensity: 'compact' });
  });

  it('查询函数跟着 <html> 上的属性走', () => {
    expect(hoverLiftEnabled()).toBe(true);
    expect(wallHoverZoom()).toBe(true);
    expect(photoClickAction()).toBe('edit');
    expect(uiDensity()).toBe('normal');
    expect(railScrollbarAlways()).toBe(false);

    applyUiPrefs(
      {
        ...DEFAULT_UI_PREFS,
        hoverLift: false,
        wallHoverZoom: false,
        photoClickAction: 'select',
        uiDensity: 'relaxed',
        railScrollbar: 'always',
      },
      false,
    );

    expect(hoverLiftEnabled()).toBe(false);
    expect(wallHoverZoom()).toBe(false);
    expect(photoClickAction()).toBe('select');
    expect(uiDensity()).toBe('relaxed');
    expect(railScrollbarAlways()).toBe(true);
  });
});

describe('与 AppSettings 的转换', () => {
  it('uiPrefsFromSettings 能吃老数据（缺字段）', () => {
    expect(uiPrefsFromSettings({ hoverLift: false })).toEqual({ ...DEFAULT_UI_PREFS, hoverLift: false });
  });

  it('uiPrefsToSettings 输出可以直接合并回 AppSettings 的字段', () => {
    const prefs = { ...DEFAULT_UI_PREFS, photoClickAction: 'select' as const };
    expect(uiPrefsToSettings(prefs)).toEqual(prefs);
  });

  it('往返转换不丢字段', () => {
    const prefs = {
      uiDensity: 'compact' as const,
      hoverLift: false,
      railScrollbar: 'always' as const,
      railWidth: 'narrow' as const,
      autoHideHeader: true,
      cornerStyle: 'sharp' as const,
      wallHoverZoom: false,
      photoClickAction: 'select' as const,
    };
    expect(uiPrefsFromSettings(uiPrefsToSettings(prefs))).toEqual(prefs);
  });
});
