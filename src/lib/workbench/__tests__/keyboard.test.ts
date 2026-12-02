// src/lib/workbench/__tests__/keyboard.test.ts
// 0.9.0：工作台键盘流（不抢全局快捷键、输入框内不触发、弹层内只留 Esc）。

import { describe, expect, it } from 'vitest';

import { resolveWorkbenchShortcut, stepIndex, toggleId } from '@/lib/workbench/keyboard';
import { resolveGlobalShortcut } from '@/lib/shortcuts';

interface FakeTarget {
  tagName?: string;
  isContentEditable?: boolean;
}

const body = { tagName: 'BODY' } as unknown as EventTarget;
const input = { tagName: 'INPUT' } as unknown as EventTarget;
const textarea = { tagName: 'TEXTAREA' } as unknown as EventTarget;

function key(
  value: string,
  extra: {
    ctrl?: boolean;
    meta?: boolean;
    shift?: boolean;
    alt?: boolean;
    target?: FakeTarget | EventTarget;
    isComposing?: boolean;
  } = {},
) {
  return {
    key: value,
    ctrlKey: extra.ctrl ?? false,
    metaKey: extra.meta ?? false,
    shiftKey: extra.shift ?? false,
    altKey: extra.alt ?? false,
    target: (extra.target as EventTarget) ?? body,
    isComposing: extra.isComposing,
  };
}

describe('工作台快捷键映射', () => {
  it('J/K 上下张，方向键同样可用', () => {
    expect(resolveWorkbenchShortcut(key('j'))).toBe('next-photo');
    expect(resolveWorkbenchShortcut(key('K'))).toBe('prev-photo');
    expect(resolveWorkbenchShortcut(key('ArrowDown'))).toBe('next-photo');
    expect(resolveWorkbenchShortcut(key('ArrowUp'))).toBeNull(); // 只在 J/K/←/→ 里定义
    expect(resolveWorkbenchShortcut(key('ArrowRight'))).toBe('open-editor');
    expect(resolveWorkbenchShortcut(key('ArrowLeft'))).toBe('prev-photo');
  });

  it('Enter 打开编辑，X 切换选中，Shift+A 全选，G 批量生成，Delete 删除', () => {
    expect(resolveWorkbenchShortcut(key('Enter'))).toBe('open-editor');
    expect(resolveWorkbenchShortcut(key('x'))).toBe('toggle-select');
    expect(resolveWorkbenchShortcut(key('A', { shift: true }))).toBe('select-all');
    expect(resolveWorkbenchShortcut(key('a', { shift: true }))).toBe('select-all');
    expect(resolveWorkbenchShortcut(key('a'))).toBeNull();
    expect(resolveWorkbenchShortcut(key('g'))).toBe('batch-generate');
    expect(resolveWorkbenchShortcut(key('G'))).toBe('batch-generate');
    expect(resolveWorkbenchShortcut(key('Delete'))).toBe('delete-selected');
    expect(resolveWorkbenchShortcut(key('Backspace'))).toBe('delete-selected');
  });

  it('Esc 永远是「关掉最上面那层」，弹层打开时也是', () => {
    expect(resolveWorkbenchShortcut(key('Escape'))).toBe('escape');
    expect(resolveWorkbenchShortcut(key('Escape'), { overlayOpen: true })).toBe('escape');
  });

  it('不抢全局快捷键：Ctrl+K / Ctrl+N / Ctrl+, 一律放行', () => {
    for (const combo of ['k', 'n', ',']) {
      expect(resolveWorkbenchShortcut(key(combo, { ctrl: true }))).toBeNull();
      expect(resolveWorkbenchShortcut(key(combo, { meta: true }))).toBeNull();
      // 全局判定确实认这几个键，说明这里放行是对的
      expect(resolveGlobalShortcut(key(combo, { ctrl: true }))).not.toBeNull();
    }
    expect(resolveWorkbenchShortcut(key('j', { ctrl: true }))).toBeNull();
    expect(resolveWorkbenchShortcut(key('Enter', { ctrl: true }))).toBeNull();
    // `?` 交给全局的帮助面板
    expect(resolveWorkbenchShortcut(key('?'))).toBe('help-shortcuts');
    expect(resolveGlobalShortcut(key('?'))).toBe('help');
  });

  it('输入框里一律不触发（搜索框、重命名、编辑面板）', () => {
    expect(resolveWorkbenchShortcut(key('j', { target: input }))).toBeNull();
    expect(resolveWorkbenchShortcut(key('Delete', { target: textarea }))).toBeNull();
    expect(resolveWorkbenchShortcut(key('A', { shift: true, target: input }))).toBeNull();
    expect(
      resolveWorkbenchShortcut(key('x', { target: { tagName: 'DIV', isContentEditable: true } })),
    ).toBeNull();
  });

  it('输入法组字中的 Enter 不当成「打开编辑」', () => {
    expect(resolveWorkbenchShortcut(key('Enter', { isComposing: true }))).toBeNull();
    expect(resolveWorkbenchShortcut(key('g', { isComposing: true }))).toBeNull();
  });

  it('弹层打开时只处理 Esc，避免在确认框里把背后的照片取消选中', () => {
    expect(resolveWorkbenchShortcut(key('x'), { overlayOpen: true })).toBeNull();
    expect(resolveWorkbenchShortcut(key('g'), { overlayOpen: true })).toBeNull();
    expect(resolveWorkbenchShortcut(key('Delete'), { overlayOpen: true })).toBeNull();
  });

  it('AltGr（Ctrl+Alt）不算快捷键', () => {
    const event = { ...key('j'), altKey: true, ctrlKey: true, getModifierState: () => true };
    expect(resolveWorkbenchShortcut(event)).toBeNull();
  });
});

describe('步进与选中集合', () => {
  it('步进夹在两端；没有当前项时从头/尾开始', () => {
    expect(stepIndex(0, 1, 5)).toBe(1);
    expect(stepIndex(4, 1, 5)).toBe(4);
    expect(stepIndex(0, -1, 5)).toBe(0);
    expect(stepIndex(-1, 1, 5)).toBe(0);
    expect(stepIndex(-1, -1, 5)).toBe(4);
    expect(stepIndex(0, 1, 0)).toBe(-1);
  });

  it('切换选中集合是纯函数', () => {
    const ids = ['a'];
    expect(toggleId(ids, 'b')).toEqual(['a', 'b']);
    expect(toggleId(ids, 'a')).toEqual([]);
    expect(ids).toEqual(['a']);
  });
});
