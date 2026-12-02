// src/lib/__tests__/window-state.test.ts
// 回归：Electron 主进程的窗口状态（位置 / 尺寸 / 最大化）要能落盘并在下次启动收回屏幕内。
// 以前每次启动都按 workAreaSize 重算，用户调好的窗口每次都得再调一遍。
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const state = require('../../../electron/window-state.cjs') as {
  WINDOW_STATE_FILE: string;
  windowStateFile: (dir: string) => string;
  normalizeWindowState: (value: unknown) => null | {
    x: number;
    y: number;
    width: number;
    height: number;
    maximized: boolean;
  };
  readWindowState: (file: string) => null | {
    x: number;
    y: number;
    width: number;
    height: number;
    maximized: boolean;
  };
  writeWindowState: (file: string, value: unknown) => boolean;
  fitBoundsToWorkArea: (
    bounds: { x: number; y: number; width: number; height: number },
    workArea: { x: number; y: number; width: number; height: number },
  ) => { x: number; y: number; width: number; height: number };
};

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ps-window-state-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('normalizeWindowState', () => {
  it('接受完整状态，mode/多余字段被丢掉', () => {
    expect(
      state.normalizeWindowState({ x: 10.4, y: 20.6, width: 1200, height: 800, maximized: true, extra: 1 }),
    ).toEqual({ x: 10, y: 21, width: 1200, height: 800, maximized: true });
  });

  it('缺字段 / NaN / 尺寸过小 / 非对象一律当没有', () => {
    for (const bad of [
      null,
      undefined,
      [],
      'x',
      { x: 0, y: 0, width: 1200 },
      { x: 0, y: 0, width: Number.NaN, height: 800 },
      { x: 0, y: 0, width: 100, height: 100 },
    ]) {
      expect(state.normalizeWindowState(bad)).toBeNull();
    }
  });

  it('maximized 只认 true', () => {
    const base = { x: 0, y: 0, width: 1000, height: 700 };
    expect(state.normalizeWindowState({ ...base, maximized: 'yes' })?.maximized).toBe(false);
    expect(state.normalizeWindowState(base)?.maximized).toBe(false);
  });
});

describe('读写窗口状态', () => {
  it('写到 userData 下再读回来，值一致', () => {
    const file = state.windowStateFile(dir);
    expect(file.endsWith(state.WINDOW_STATE_FILE)).toBe(true);

    expect(
      state.writeWindowState(file, { x: 120, y: 80, width: 1440, height: 900, maximized: true }),
    ).toBe(true);

    expect(state.readWindowState(file)).toEqual({
      x: 120,
      y: 80,
      width: 1440,
      height: 900,
      maximized: true,
    });
    // 文件是真 json，不是别的编码
    expect(JSON.parse(readFileSync(file, 'utf8')).maximized).toBe(true);
  });

  it('文件不存在 / 坏 json 都返回 null，不抛错', () => {
    const missing = state.windowStateFile(join(dir, 'nope'));
    expect(state.readWindowState(missing)).toBeNull();

    const broken = state.windowStateFile(dir);
    writeFileSync(broken, '{ not json', 'utf8');
    expect(state.readWindowState(broken)).toBeNull();
  });

  it('无效状态不写盘（返回 false）', () => {
    const file = state.windowStateFile(dir);
    expect(state.writeWindowState(file, { x: 0, y: 0, width: 1, height: 1 })).toBe(false);
    expect(state.readWindowState(file)).toBeNull();
  });
});

describe('fitBoundsToWorkArea', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

  it('放得下的窗口原样保留（用户手动调的尺寸不被改）', () => {
    const bounds = { x: 100, y: 60, width: 1280, height: 860 };
    expect(state.fitBoundsToWorkArea(bounds, workArea)).toEqual(bounds);
  });

  it('上次窗口落在已拔掉的副屏上：收回到工作区中间', () => {
    const offscreen = { x: 2400, y: 300, width: 1280, height: 860 };
    const fixed = state.fitBoundsToWorkArea(offscreen, workArea);
    expect(fixed.width).toBe(1280);
    expect(fixed.height).toBe(860);
    expect(fixed.x).toBe(Math.floor((1920 - 1280) / 2));
    expect(fixed.y).toBe(Math.floor((1040 - 860) / 2));
    expect(fixed.x + fixed.width).toBeLessThanOrEqual(1920);
    expect(fixed.y + fixed.height).toBeLessThanOrEqual(1040);
  });

  it('比工作区还大的窗口缩到工作区大小', () => {
    const huge = { x: -50, y: -50, width: 2600, height: 1500 };
    const fixed = state.fitBoundsToWorkArea(huge, workArea);
    expect(fixed).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
  });

  it('负坐标（副屏在左侧）也能正确判定', () => {
    const leftScreen = { x: -1600, y: 0, width: 1600, height: 900 };
    const bounds = { x: -1200, y: 40, width: 1000, height: 800 };
    expect(state.fitBoundsToWorkArea(bounds, leftScreen)).toEqual(bounds);
  });
});
